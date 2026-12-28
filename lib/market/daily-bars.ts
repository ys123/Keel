import 'server-only';
// Daily bars, from one source: Tiingo, stored in Mongo (market_daily_bars). Every reader (the order card's reference
// close and markup, ledger valuation, dividends, total return, base rates) reads the store; a read that finds the
// store behind the last complete session fetches only the missing days first.
//
// Which symbols are stored (R54, two rules; the same sentences are in Profile and docs/USER_GUIDE.md#data-storage):
//   Power:   every symbol looked at is stored: opened on a stock page, compared on /market, picked in search, plus
//            watchlists, holdings and the ETF basket. Ten years on first sight, then one bar each trading day after
//            the close (sync-bars). Kept up to date for good: no rule stops a symbol that nobody opens any more.
//            Safety cap 6,000 symbols by default (R72; TIINGO_MAX_STORED in .env, lib/tiingo-plan.ts); past it a new
//            symbol is shown but not stored.
//   Starter: what the system needs is always stored, plus watchlist symbols: (1) holdings and the ETF basket, always,
//            even past the cap (the order card, ledger and total return read them); (2) watchlist symbols, first added
//            first, until both together make 30; (3) nothing else. Everything else is shown from memory for six hours
//            (lib/market/tiingo.ts).
// Only daily bars are stored on either plan; five-minute bars and live prices stay in memory.
// Switching plans deletes nothing: after Power -> Starter a looked-at symbol keeps its bars but stops being updated
// ("paused" in Profile); after Starter -> Power only symbols looked at from then on are stored. A symbol taken off a
// Starter watchlist keeps its bars, unupdated; added again, only the missing days are fetched.
// "Looked at" is noted in market_bar_status (storedSince, origin, lastViewedAt). lastViewedAt is a record only.

import { connectToDatabase } from '@/database/mongoose';
import { marketDailyBarModel } from '@/database/models/market-daily-bar.model';
import { marketBarStatusModel, type BarFailureReason, type StoreOrigin } from '@/database/models/market-bar-status.model';
import { providerEventModel } from '@/database/models/provider-event.model';
import { fillModel } from '@/database/models/ledger.model';
import { watchlistModel } from '@/database/models/watchlist.model';
import { readPolicySymbols } from '@/lib/policy-store';
import { addDays, isTradingDay, nowInNewYork } from '@/lib/nyse-calendar';
import { assessFreshness, lastCompleteSession, type Freshness } from '@/lib/market/freshness';
import { fetchTiingoHistory, getUnstoredDailyBars, getUnstoredLongBars } from '@/lib/market/tiingo';
import { tiingoTicker, type TiingoError } from '@/lib/tiingo';
import { getBackgroundTiingoCredentials } from '@/lib/secrets/api-keys';
import { DEFAULT_TIINGO_PLAN, tiingoLimits, type TiingoPlan } from '@/lib/tiingo-plan';

export type { StoreOrigin };

// date = exchange-local YYYY-MM-DD (also the ex-date of divCash). Raw prices; adjClose is split- and dividend-adjusted.
export type DailyBar = {
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    adjClose: number;
    divCash: number;
    splitFactor: number;
    /** R71: shares traded that day (Tiingo, all US exchanges) and the same restated for later splits as of fetchedAt.
     *  null/absent = not stored yet (a row from before R71 that the volume backfill hasn't reached). */
    volume?: number | null;
    adjVolume?: number | null;
    source: 'tiingo';
    fetchedAt: string; // ISO time the row was fetched
};

export const BACKFILL_YEARS = 10;
// After a failed or empty fetch, a symbol is not asked about again for this long
const RETRY_AFTER_MS = 60 * 60_000;
const STORED_TTL_MS = 10 * 60_000;
const VIEW_NOTE_MS = 10 * 60_000; // lastViewedAt is written at most this often per symbol and account

const normalize = (symbol: string) => (symbol || '').trim().toUpperCase();

// ---- stored symbols (R54) ----------------------------------------------------------------------------------------

export type StoreInputs = {
    held: readonly string[];
    basket: readonly string[];
    /** Watchlist symbols, first added (by any account) first. */
    watched: readonly string[];
    /** Symbols already stored (storedSince set), oldest first: on Power they stay stored. */
    storedBefore: readonly string[];
};

export type StorePick = {
    /** Symbols kept up to date, with why. Held and basket first, always. */
    stored: Map<string, StoreOrigin>;
    /** Watchlist symbols (or, on Power, stored ones) the cap left out: shown from memory, not stored. */
    overflow: string[];
};

/** The two rules as one pure function. cap: the plan's maxStored; held and basket ignore it. */
export function pickStored(plan: TiingoPlan, inputs: StoreInputs, cap = tiingoLimits(plan).maxStored): StorePick {
    const stored = new Map<string, StoreOrigin>();
    const overflow: string[] = [];
    const add = (raw: string, origin: StoreOrigin, always: boolean) => {
        const s = normalize(raw);
        if (!tiingoTicker(s) || stored.has(s)) return;
        if (always || stored.size < cap) stored.set(s, origin);
        else if (!overflow.includes(s)) overflow.push(s);
    };
    for (const s of inputs.held) add(s, 'held', true);
    for (const s of inputs.basket) add(s, 'basket', true);
    for (const s of inputs.watched) add(s, 'watchlist', false);
    if (plan === 'power') for (const s of inputs.storedBefore) add(s, 'viewed', false);
    return { stored, overflow: overflow.filter((s) => !stored.has(s)) };
}

export type StoreState = StorePick & {
    plan: TiingoPlan;
    cap: number;
    /** Stored once, no longer kept up to date (Power -> Starter, or off a Starter watchlist). Bars kept. */
    paused: string[];
};

let storeCache: { state: StoreState; until: number } | null = null;

async function readStoreInputs(): Promise<StoreInputs & { everStored: string[] }> {
    const empty = { held: [], basket: [], watched: [], storedBefore: [], everStored: [] };
    try {
        const db = await connectToDatabase();
        const [held, watchRows, basket, statusRows] = await Promise.all([
            fillModel(db).distinct('symbol') as Promise<string[]>,
            watchlistModel(db).find({}, { _id: 0, symbol: 1, addedAt: 1 }).lean() as Promise<{ symbol: string; addedAt?: Date }[]>,
            readPolicySymbols(),
            marketBarStatusModel(db).find({ storedSince: { $ne: null } }, { _id: 0, symbol: 1, storedSince: 1, origin: 1 }).lean() as Promise<{ symbol: string; storedSince: Date; origin?: StoreOrigin | null }[]>,
        ]);
        // A symbol on several watchlists counts from its earliest add
        const first = new Map<string, number>();
        for (const r of watchRows) {
            const s = normalize(r.symbol);
            const at = r.addedAt ? new Date(r.addedAt).getTime() : 0;
            if (!first.has(s) || at < first.get(s)!) first.set(s, at);
        }
        const watched = [...first.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(([s]) => s);
        const byTime = [...statusRows].sort((a, b) => new Date(a.storedSince).getTime() - new Date(b.storedSince).getTime() || a.symbol.localeCompare(b.symbol));
        // Only symbols first stored because someone looked at them carry over on Power; a symbol stored as a holding,
        // basket or watchlist symbol that is none of those any more is also kept (it was looked at to get there).
        const everStored = byTime.map((r) => normalize(r.symbol));
        return { held: [...held].sort(), basket, watched, storedBefore: everStored, everStored };
    } catch (e) {
        console.warn('[daily-bars] stored symbols: database unavailable', e instanceof Error ? e.message : e);
        return empty;
    }
}

/** Which symbols are stored now, which the cap left out and which are paused. Cached ten minutes; forgotten when a
 *  watchlist, the plan or a looked-at symbol changes it. */
// Review of batch 11: callers that ask at the same moment while the cache is cold (Profile's data-sources tab asks twice
// in one Promise.all) share one read instead of each reading every status row and working the set out again.
let storeLoading: Promise<StoreState> | null = null;
let storeGen = 0;

export async function getStoreState(): Promise<StoreState> {
    if (storeCache && storeCache.until > Date.now()) return storeCache.state;
    if (storeLoading) return storeLoading;
    const gen = storeGen;
    const load = (async () => {
        const [inputs, plan] = await Promise.all([readStoreInputs(), backgroundPlan()]);
        const cap = tiingoLimits(plan).maxStored;
        const pick = pickStored(plan, inputs, cap);
        const paused = inputs.everStored.filter((s) => !pick.stored.has(s));
        const state: StoreState = { ...pick, plan, cap, paused };
        // Forgotten while it was read (a watchlist or the plan changed): use it this once, don't keep it
        if (gen === storeGen) storeCache = { state, until: Date.now() + STORED_TTL_MS };
        return state;
    })().finally(() => { if (storeLoading === load) storeLoading = null; });
    storeLoading = load;
    return load;
}

/** The symbols kept up to date, held and basket first. */
export async function getStoredSymbols(): Promise<string[]> {
    return [...(await getStoreState()).stored.keys()];
}

// The plan of the key the background fill uses: it pays for every stored symbol, so it sets the rule and the cap.
async function backgroundPlan(): Promise<TiingoPlan> {
    try {
        return (await getBackgroundTiingoCredentials()).plan;
    } catch {
        return DEFAULT_TIINGO_PLAN;
    }
}

/** Forget the cached stored set (a watchlist or the plan changed): the next read works it out again. */
export function forgetStoredSymbols() {
    storeCache = null;
    storeLoading = null;
    storeGen++;
}

const viewNoted = new Map<string, number>();

/**
 * R54: someone looked at a symbol (stock page, /market compare, search). Always noted (lastViewedAt, viewedBy: record
 * only). On Power a symbol not yet stored starts being stored from now, unless the cap (6,000 by default) is reached. Answers
 * whether the symbol is stored after the note.
 */
export async function noteViewed(rawSymbol: string, userId?: string, now = new Date()): Promise<boolean> {
    const symbol = normalize(rawSymbol);
    if (!tiingoTicker(symbol)) return false;
    let state = await getStoreState();
    const key = `${symbol}\u0000${userId ?? ''}`;
    const last = viewNoted.get(key);
    const startStoring = state.plan === 'power' && !state.stored.has(symbol) && state.stored.size < state.cap;
    if (!startStoring && last && now.getTime() - last < VIEW_NOTE_MS) return state.stored.has(symbol);
    if (viewNoted.size >= 5_000) viewNoted.clear(); // a throttle only: forgetting it costs one extra write per symbol
    viewNoted.set(key, now.getTime());
    try {
        const db = await connectToDatabase();
        const Status = marketBarStatusModel(db);
        await Status.updateOne(
            { symbol },
            { $set: { lastViewedAt: now }, ...(userId ? { $addToSet: { viewedBy: userId } } : {}) },
            { upsert: true },
        );
        if (startStoring) {
            await Status.updateOne({ symbol, storedSince: null }, { $set: { storedSince: now, origin: 'viewed' } });
            forgetStoredSymbols();
            state = await getStoreState();
        }
    } catch (e) {
        console.warn('[daily-bars] view note failed', symbol, e instanceof Error ? e.message : e);
    }
    return state.stored.has(symbol);
}

// ---- store -----------------------------------------------------------------------------------------------------

type Row = Omit<DailyBar, 'fetchedAt'> & { fetchedAt: Date | string };
const toBar = (r: Row): DailyBar => ({
    date: r.date, open: r.open, high: r.high, low: r.low, close: r.close, adjClose: r.adjClose,
    divCash: r.divCash ?? 0, splitFactor: r.splitFactor ?? 1,
    volume: typeof r.volume === 'number' ? r.volume : null, adjVolume: typeof r.adjVolume === 'number' ? r.adjVolume : null, source: 'tiingo',
    fetchedAt: r.fetchedAt instanceof Date ? r.fetchedAt.toISOString() : String(r.fetchedAt),
});

function needsCorrection(row: { date: string; fetchedAt?: Date | string }, now: Date) {
    const fetched = new Date(row.fetchedAt ?? '');
    if (!Number.isFinite(fetched.getTime())) return true;
    const cur = nowInNewYork(now);
    const prior = nowInNewYork(fetched);
    return (cur.date > row.date || (cur.date === row.date && cur.minutes >= 1200)) &&
        (prior.date < row.date || (prior.date === row.date && prior.minutes < 1200));
}

async function latestStoredDate(symbol: string): Promise<string | null> {
    return (await latestRow(symbol))?.date ?? null;
}

async function latestRow(symbol: string) {
    const db = await connectToDatabase();
    return marketDailyBarModel(db).findOne({ symbol }, { date: 1, fetchedAt: 1 }).sort({ date: -1 }).lean();
}

async function storeBars(symbol: string, bars: readonly DailyBar[]) {
    const db = await connectToDatabase();
    const Bars = marketDailyBarModel(db);
    if (!bars.length) return;
    await Bars.bulkWrite(bars.map((b) => ({
        updateOne: {
            filter: { symbol, date: b.date },
            update: { $set: { ...b, symbol, fetchedAt: new Date(b.fetchedAt) } },
            upsert: true,
        },
    })), { ordered: false });
}

// ---- sync ------------------------------------------------------------------------------------------------------

const lastAttempt = new Map<string, number>();
const syncing = new Map<string, Promise<SyncOutcome>>();

/** What one sync of a symbol did. 'budget': Tiingo's hourly/daily cap or the caller's request limit ran out first. */
export type SyncOutcome =
    | { status: 'current' | 'throttled' | 'stored' }
    | { status: 'failed'; reason: BarFailureReason }
    | { status: 'budget' };

/** Requests a caller allows a run of syncs (POST /api/market/sync-bars passes 20, Power 500); each Tiingo fetch takes one. */
export type RequestLimit = { left: number; background?: boolean };

const reasonOf = (e: TiingoError): BarFailureReason =>
    e === 'no-data' ? 'noData' : e === 'quota' ? 'rateLimited' : e === 'invalid' ? 'invalidKey' : 'network';

// Remembers the outcome of a request for Profile (R18), and on success (R54) when the symbol was first stored, why,
// and its newest stored bar. Best effort: the bars matter, the note doesn't.
// volumeFilled (R71): the stored rows came from a full ten-year fetch, so every one has its volume.
async function noteAttempt(symbol: string, at: Date, reason: BarFailureReason | null, lastDate?: string | null, volumeFilled = false) {
    try {
        const db = await connectToDatabase();
        const Status = marketBarStatusModel(db);
        await Status.updateOne(
            { symbol },
            { $set: reason ? { lastAttemptAt: at, lastError: reason, lastErrorAt: at } : { lastAttemptAt: at, lastSuccessAt: at, lastError: null, ...(lastDate ? { lastDate } : {}), ...(volumeFilled ? { volumeFilledAt: at } : {}) } },
            { upsert: true },
        );
        if (!reason && lastDate) {
            const origin = storeCache?.state.stored.get(symbol) ?? 'viewed';
            await Status.updateOne({ symbol, storedSince: null }, { $set: { storedSince: at, origin } });
        }
    } catch { /* status only */ }
}

// A symbol stored only because someone looked at it (Power) that Tiingo has no bars for (a typo, a delisted or
// non-US ticker): it leaves the stored set again, so it doesn't take one of the stored places and one request every
// sync-bars run for good. Held, basket and watchlist symbols are picked again from their own lists.
async function forgetUnknownViewed(symbol: string) {
    try {
        const db = await connectToDatabase();
        const r = await marketBarStatusModel(db).updateOne({ symbol, origin: { $in: ['viewed', 'grid'] }, lastSuccessAt: null }, { $set: { storedSince: null, origin: null } });
        if (r.modifiedCount) forgetStoredSymbols();
    } catch { /* status only */ }
}

// Brings a stored symbol's bars up to the last complete session. Ten years on first sight; afterwards from the day
// a week before the newest stored bar. A split in the new rows changes every older adjClose, so the whole history is
// fetched again and replaced. Failures leave the store as it was and are noted with their reason.
async function syncSymbol(symbol: string, limit?: RequestLimit, now = new Date()): Promise<SyncOutcome> {
    if (!tiingoTicker(symbol)) {
        // Noted once an hour, not on every page read
        const t = lastAttempt.get(symbol);
        if (t && now.getTime() - t < RETRY_AFTER_MS) return { status: 'throttled' };
        lastAttempt.set(symbol, now.getTime());
        await noteAttempt(symbol, now, 'notFound');
        return { status: 'failed', reason: 'notFound' };
    }
    const row = await latestRow(symbol);
    const latest = row?.date;
    const expected = lastCompleteSession(now);
    if (latest && latest >= expected && !needsCorrection(row!, now)) return { status: 'current' };
    const tried = lastAttempt.get(symbol);
    if (tried && now.getTime() - tried < RETRY_AFTER_MS) return { status: 'throttled' };
    if (limit && limit.left <= 0) return { status: 'budget' };
    lastAttempt.set(symbol, now.getTime());

    const today = now.toISOString().slice(0, 10);
    const backfillFrom = `${Number(today.slice(0, 4)) - BACKFILL_YEARS}${today.slice(4)}`;
    // Only finished sessions are stored: a row for a session still trading (or not yet final) would otherwise stay
    // in the store for good, since the next sync starts the correction window.
    const complete = (bars: DailyBar[]) => bars.filter((b) => b.date <= expected);
    const fetch = async (from: string) => {
        if (limit) limit.left--;
        const res = await fetchTiingoHistory(symbol, from, !!limit?.background);
        // The shared hourly/daily budget was spent before any request went out: nothing to take from the run's limit
        if (limit && !res.ok && res.error === 'budget') limit.left++;
        return res;
    };
    const failed = async (error: TiingoError | 'budget' | 'noData'): Promise<SyncOutcome> => {
        if (error === 'budget') {
            lastAttempt.delete(symbol); // not the symbol's fault: the next run tries again at once
            return { status: 'budget' };
        }
        const reason = error === 'noData' ? error : reasonOf(error);
        await noteAttempt(symbol, now, reason);
        if (!latest && (reason === 'notFound' || reason === 'noData')) await forgetUnknownViewed(symbol);
        return { status: 'failed', reason };
    };
    const from = latest ? addDays(latest, -7) : backfillFrom;
    const history = await fetch(from);
    if (!history.ok) return failed(history.error);
    const fresh = complete(history.bars);
    // Compare the overlap so that a corrected or withdrawn split also refreshes
    // adjusted history, without re-fetching it on every sync after a split.
    const prior = latest ? await marketDailyBarModel(await connectToDatabase())
        .find({ symbol, date: { $gte: from } }, { date: 1, splitFactor: 1 }).sort({ date: 1 }).lean() : [];
    const known = new Map(prior.map(r => [r.date, r.splitFactor ?? 1]));
    const changed = fresh.filter(b => (known.get(b.date) ?? 1) !== (b.splitFactor ?? 1));
    if (latest && changed.length) {
        if (limit && limit.left <= 0) return failed('budget');
        const full = await fetch(backfillFrom);
        if (!full.ok) return failed(full.error);
        const bars = complete(full.bars);
        const replacements = new Map(bars.map(b => [b.date, b.splitFactor]));
        if (!bars.length || changed.some(b => replacements.get(b.date) !== b.splitFactor) ||
            prior.some(b => !replacements.has(b.date))) return failed('noData');
        // Never delete known bars before a replacement has been validated and written.
        await storeBars(symbol, bars);
        await noteAttempt(symbol, now, null, bars.at(-1)?.date ?? null, bars.length > 0);
        return { status: 'stored' };
    }
    if (!fresh.length || (latest && fresh.at(-1)!.date < latest)) return failed('noData');
    await storeBars(symbol, fresh);
    await noteAttempt(symbol, now, null, fresh.at(-1)!.date, !latest);
    if (fresh.some((b) => b.date >= expected)) lastAttempt.delete(symbol);
    return latest || fresh.length ? { status: 'stored' } : { status: 'failed', reason: 'noData' };
}

export async function ensureBars(symbol: string, limit?: RequestLimit, now?: Date): Promise<SyncOutcome> {
    const pending = syncing.get(symbol);
    if (pending) return pending;
    const run = syncSymbol(symbol, limit, now)
        .catch((e): SyncOutcome => {
            console.warn('[daily-bars] sync failed', symbol, e instanceof Error ? e.message : e);
            return { status: 'failed', reason: 'network' };
        })
        .finally(() => syncing.delete(symbol));
    syncing.set(symbol, run);
    return run;
}

// ---- volume backfill (R71) -----------------------------------------------------------------------------------------
//
// Rows stored before R71 have no volume. Each such symbol's history is fetched once more (one request, from its oldest
// stored date) and only volume/adjVolume are $set on the rows already there: close, adjClose, divCash, splitFactor
// and fetchedAt stay as they were, and no row is added (B274). market_bar_status.volumeFilledAt marks a symbol done,
// so a run that stops (the hourly cap, the run's limit, a restart) resumes with the symbols not done yet. sync-bars
// does this after bringing the bars up to date; scripts/backfill-volume.mjs calls sync-bars until nothing is left.

/** 'stop': Tiingo's 429 or a bad key, which every other symbol would meet as well. */
export type VolumeOutcome = 'filled' | 'budget' | 'failed' | { stop: BarFailureReason };

/** Symbols of `symbols` whose rows may still lack volume, in the order given. */
export async function symbolsMissingVolume(symbols: readonly string[]): Promise<string[]> {
    if (!symbols.length) return [];
    const db = await connectToDatabase();
    const done = await marketBarStatusModel(db)
        .find({ symbol: { $in: [...symbols] }, volumeFilledAt: { $ne: null } }, { _id: 0, symbol: 1 })
        .lean() as { symbol: string }[];
    const filled = new Set(done.map((r) => r.symbol));
    return symbols.filter((s) => !filled.has(s));
}

async function markVolumeFilled(symbol: string, at: Date) {
    const db = await connectToDatabase();
    await marketBarStatusModel(db).updateOne({ symbol }, { $set: { volumeFilledAt: at } }, { upsert: true });
}

/** Fills the volume of one symbol's stored rows. One Tiingo request (none when nothing is stored). */
export async function fillVolume(symbol: string, limit?: RequestLimit, now = new Date()): Promise<VolumeOutcome> {
    const db = await connectToDatabase();
    const Bars = marketDailyBarModel(db);
    const [oldest, newest] = await Promise.all([
        Bars.findOne({ symbol }, { date: 1 }).sort({ date: 1 }).lean(),
        Bars.findOne({ symbol }, { date: 1 }).sort({ date: -1 }).lean(),
    ]);
    if (!oldest || !newest) { await markVolumeFilled(symbol, now); return 'filled'; }
    if (limit && limit.left <= 0) return 'budget';
    if (limit) limit.left--;
    const res = await fetchTiingoHistory(symbol, oldest.date, !!limit?.background);
    if (!res.ok) {
        if (res.error === 'budget') { if (limit) limit.left++; return 'budget'; }
        // Tiingo has nothing for it any more (delisted): there is no volume to get, so don't ask again every run
        if (res.error === 'no-data') { await markVolumeFilled(symbol, now); return 'filled'; }
        const reason = reasonOf(res.error);
        return STOPS_RUN.has(reason) ? { stop: reason } : 'failed';
    }
    const ops = res.bars
        .filter((b) => b.date >= oldest.date && b.date <= newest.date && typeof b.volume === 'number')
        .map((b) => ({
            updateOne: {
                filter: { symbol, date: b.date },
                update: { $set: { volume: b.volume, adjVolume: typeof b.adjVolume === 'number' ? b.adjVolume : b.volume } },
            },
        }));
    if (ops.length) await Bars.bulkWrite(ops, { ordered: false });
    await markVolumeFilled(symbol, now);
    return 'filled';
}

// ---- background fill (R18) -----------------------------------------------------------------------------------------

/** Starter's requests per background run; a Power key's is in lib/tiingo-plan.ts. */
export const SYNC_MAX_REQUESTS = tiingoLimits('starter').syncMaxRequests;
export type SyncBarsResult = {
    stored: number; behind: number; added: number; updated: number; failed: number; remaining: number; requests: number;
    /** Why each failed symbol failed, so the crontab log says it without opening Profile. Market symbols only. */
    failures: Record<string, BarFailureReason>;
    /** Why the run ended before the last symbol: Tiingo's shared budget, the run's own limit, or a failure that stops it. */
    stoppedBy?: 'budget' | BarFailureReason;
    /** R71: symbols whose old rows got their volume this run, and those still waiting for it. */
    volumeFilled: number;
    volumeRemaining: number;
};

/**
 * Brings every stored symbol's bars up to date, without waiting for a page to read them (a watchlist-only symbol
 * was never read, so it was never stored). Symbols with nothing stored go first, then the most out of date. At most
 * SYNC_MAX_REQUESTS Tiingo requests per run (Power: its stored cap, R72), inside the shared hourly and daily budget; what is left waits
 * for the next run. Does not widen the stored set or its cap (R54: Starter 30; R72: Power 6,000 by default). The run is logged in provider_events.
 */
// One run at a time: a second crontab line or a retry while a run is going waits for that run (each would otherwise
// take its own requests from the shared budget).
let fillRun: Promise<SyncBarsResult> | null = null;
// trigger: who started it. 'manual' = Profile's "Pull now" (R61); its run is recorded as such, so the "last run"
// label (R64) keeps showing when the router's crontab last called, and a broken crontab is not hidden by a click.
let fillTrigger: 'cron' | 'manual' = 'cron';
export function syncStoredBars(now = new Date(), trigger: 'cron' | 'manual' = 'cron'): Promise<SyncBarsResult> {
    if (!fillRun) {
        fillTrigger = trigger;
        fillRun = syncStoredBarsOnce(now, trigger).finally(() => { fillRun = null; });
        return fillRun;
    }
    // The crontab called while a "Pull now" run was going: that run did its work, and the crontab's call still counts
    if (trigger === 'cron' && fillTrigger === 'manual') return fillRun.then(async (out) => { await recordFillRun(out, 'cron', new Date()); return out; });
    return fillRun;
}

async function recordFillRun(out: SyncBarsResult, trigger: 'cron' | 'manual', at: Date) {
    try {
        const db = await connectToDatabase();
        await providerEventModel(db).create({ provider: 'tiingo', job: 'sync-bars', ...(trigger === 'manual' ? { trigger } : {}), ok: out.failed === 0 && (!out.stoppedBy || out.stoppedBy === 'budget'), added: out.added, failed: out.failed, request: false, at });
    } catch { /* log only */ }
}

// A failure that every other symbol would meet as well (Tiingo's 429, a bad or missing key): the run stops there
// instead of spending its remaining requests on the same answer.
const STOPS_RUN: ReadonlySet<BarFailureReason> = new Set(['rateLimited', 'invalidKey']);
/** R72: Tiingo requests a Power fill keeps in flight at once. */
export const POWER_SYNC_CONCURRENCY = 6;

async function syncStoredBarsOnce(now: Date, trigger: 'cron' | 'manual'): Promise<SyncBarsResult> {
    const symbols = await getStoredSymbols();
    const latest = await getStoredLatest(symbols, { count: false });
    const expected = lastCompleteSession(now);
    const behind = symbols
        .filter((s) => !latest[s] || latest[s]!.date < expected || needsCorrection(latest[s]!, now))
        .sort((a, b) => (latest[a]?.date ?? '').localeCompare(latest[b]?.date ?? '') || a.localeCompare(b));
    const { key, plan } = await getBackgroundTiingoCredentials();
    const maxRequests = tiingoLimits(plan).syncMaxRequests;
    const limit: RequestLimit = { left: maxRequests, background: true };
    const out: SyncBarsResult = { stored: symbols.length, behind: behind.length, added: 0, updated: 0, failed: 0, remaining: 0, requests: 0, failures: {}, volumeFilled: 0, volumeRemaining: 0 };
    // No key at all (none in .env, none saved in Profile): say so once instead of failing every symbol
    if (behind.length && !key) {
        out.remaining = behind.length;
        out.stoppedBy = 'invalidKey';
        await recordFillRun(out, trigger, now);
        console.warn('[sync-bars] no Tiingo key: set TIINGO_API_KEY in .env or save one in Profile → API keys');
        return out;
    }
    // R72: Power fills a large new source (an index's 1,770 holdings) in one run, a few symbols at a time; Starter
    // one at a time as before. The run's limit and Tiingo's hourly cap still apply to every request: when either runs
    // out the run stops and the symbols not reached stay behind for the next run (none is lost: each run starts from
    // what the store holds).
    const workers = plan === 'power' ? POWER_SYNC_CONCURRENCY : 1;
    let next = 0;
    let stop = false;
    const done = new Set<number>();
    const work = async () => {
        while (!stop && next < behind.length) {
            const i = next++;
            const s = behind[i];
            const r = await ensureBars(s, limit, now);
            if (r.status === 'budget') { out.stoppedBy ??= 'budget'; stop = true; continue; }
            if (r.status === 'throttled') continue;
            done.add(i);
            if (r.status === 'stored') { if (latest[s]) out.updated++; else out.added++; }
            else if (r.status === 'failed') {
                out.failed++;
                out.failures[s] = r.reason;
                if (STOPS_RUN.has(r.reason)) { out.stoppedBy ??= r.reason; stop = true; }
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(workers, behind.length) }, work));
    const k = done.size;
    out.remaining = behind.length - k;

    // R71: then the volume of rows stored before R71, with what is left of the run's requests. A new symbol's ten-year
    // backfill above already brought it, so this only touches older symbols, once each.
    let missing: string[] = [];
    try { missing = await symbolsMissingVolume(symbols); } catch { /* status only: try next run */ }
    let vNext = 0;
    const vWork = async () => {
        while (!stop && vNext < missing.length) {
            const s = missing[vNext++];
            const r = await fillVolume(s, limit, now).catch((): VolumeOutcome => 'failed');
            if (r === 'budget') { out.stoppedBy ??= 'budget'; stop = true; }
            else if (r === 'filled') out.volumeFilled++;
            else if (r === 'failed') out.failed++;
            else if (typeof r === 'object') { out.stoppedBy ??= r.stop; stop = true; }
        }
    };
    if (missing.length) await Promise.all(Array.from({ length: Math.min(workers, missing.length) }, vWork));
    out.volumeRemaining = missing.length - out.volumeFilled;
    out.requests = maxRequests - limit.left;
    const why = Object.entries(out.failures).map(([sym, r]) => `${sym}:${r}`).join(',');
    console.log(`[sync-bars] stored=${out.stored} behind=${out.behind} added=${out.added} updated=${out.updated} failed=${out.failed}${why ? ` (${why})` : ''} remaining=${out.remaining} volumeFilled=${out.volumeFilled} volumeRemaining=${out.volumeRemaining} requests=${out.requests}${out.stoppedBy ? ` stoppedBy=${out.stoppedBy}` : ''}`);
    await recordFillRun(out, trigger, now);
    return out;
}

// ---- reads -----------------------------------------------------------------------------------------------------

export type BarsResult = { bars: DailyBar[]; stored: boolean; freshness: Freshness };

// Bars oldest first, from sinceDate (YYYY-MM-DD) on; all stored history when omitted. null = no data at all (no key,
// Tiingo unreachable on first sight, or an unknown symbol).
// storedOnly: never make a Tiingo request for a symbol outside the stored set (null instead), for callers that would
// throw an unstored answer away. viewed: a person is looking at the symbol (stock page, /market compare), so on Power
// it is stored from now on (R54); pass the account so Profile can list it for them.
export async function getDailyBarsResult(rawSymbol: string, sinceDate?: string, opts: { storedOnly?: boolean; viewedBy?: string; longHistory?: boolean } = {}): Promise<BarsResult | null> {
    const symbol = normalize(rawSymbol);
    if (!tiingoTicker(symbol)) return null;
    const stored = opts.viewedBy !== undefined
        ? await noteViewed(symbol, opts.viewedBy || undefined)
        : (await getStoreState()).stored.has(symbol);
    if (stored) {
        try {
            await ensureBars(symbol);
            const db = await connectToDatabase();
            const rows = await marketDailyBarModel(db)
                .find({ symbol, ...(sinceDate ? { date: { $gte: sinceDate } } : {}) }, { _id: 0, symbol: 0 })
                .sort({ date: 1 })
                .lean();
            const bars = rows.filter((r) => isTradingDay(r.date)).map((r) => toBar(r as unknown as Row));
            const lastDate = bars.at(-1)?.date ?? (await latestStoredDate(symbol));
            if (!lastDate) return null;
            return { bars, stored: true, freshness: assessFreshness(lastDate) };
        } catch (e) {
            console.warn('[daily-bars] store unavailable', symbol, e instanceof Error ? e.message : e);
        }
    }
    if (opts.storedOnly) return null;
    // Not stored (Starter outside watchlist/holdings/basket, or past a cap): from memory, six hours. R57's pre-add check
    // asks for ten years instead of the usual 400 days (still one request, still not stored).
    const bars = opts.longHistory ? await getUnstoredLongBars(symbol) : await getUnstoredDailyBars(symbol);
    if (!bars) return null;
    const since = sinceDate ? bars.filter((b) => b.date >= sinceDate) : bars;
    return { bars: since, stored: false, freshness: assessFreshness(bars.at(-1)?.date ?? null) };
}

// The newest bar's date for a symbol, after bringing a stored one up to date: one indexed read instead of the whole
// history, for caches keyed by the last close. null for a symbol that isn't stored.
export async function getLatestStoredDate(rawSymbol: string): Promise<string | null> {
    const symbol = normalize(rawSymbol);
    if (!tiingoTicker(symbol) || !(await getStoreState()).stored.has(symbol)) return null;
    try {
        await ensureBars(symbol);
        return await latestStoredDate(symbol);
    } catch {
        return null;
    }
}

export async function getDailyBars(symbol: string, sinceDate?: string): Promise<DailyBar[] | null> {
    return (await getDailyBarsResult(symbol, sinceDate))?.bars ?? null;
}

// YYYY-MM-DD `days` calendar days before today (UTC), for sinceDate.
export const daysAgo = (days: number, now = new Date()) => addDays(now.toISOString().slice(0, 10), -days);

// Newest stored bar per symbol, for Profile's data-sources card. No fetching.
// count: false skips counting each symbol's rows (sync-bars only needs the date; on Power that is up to 6,000 counts).
export async function getStoredLatest(symbols: readonly string[], opts: { count?: boolean } = {}): Promise<Record<string, { date: string; close: number; fetchedAt: string; count: number } | null>> {
    const out: Record<string, { date: string; close: number; fetchedAt: string; count: number } | null> = {};
    try {
        const db = await connectToDatabase();
        const Bars = marketDailyBarModel(db);
        const withCount = opts.count !== false;
        await Promise.all(symbols.map(async (s) => {
            const [row, count] = await Promise.all([
                Bars.findOne({ symbol: s }, { date: 1, close: 1, fetchedAt: 1 }).sort({ date: -1 }).lean(),
                withCount ? Bars.countDocuments({ symbol: s }) : Promise.resolve(0),
            ]);
            out[s] = row ? { date: row.date, close: row.close, fetchedAt: new Date(row.fetchedAt).toISOString(), count } : null;
        }));
    } catch {
        for (const s of symbols) out[s] ??= null;
    }
    return out;
}

// Tests only
export function resetDailyBarsState() {
    storeCache = null;
    storeLoading = null;
    storeGen++;
    viewNoted.clear();
    lastAttempt.clear();
    syncing.clear();
    fillRun = null;
}

/** Read-only snapshot. In particular do not run ensureBars, register a view or request a backfill. */
export async function storedSeries(symbols: readonly string[]): Promise<Record<string, DailyBar[]>> {
    const result: Record<string, DailyBar[]> = Object.create(null);
    if (!symbols.length) return result;
    const db = await connectToDatabase();
    const rows = await marketDailyBarModel(db).find({ symbol: { $in: symbols } }).sort({ symbol: 1, date: 1 }).lean();
    for (const row of rows) (result[row.symbol] ??= []).push(toBar(row as unknown as Row));
    return result;
}
