import 'server-only';
// What the Profile data-sources card shows about market data: the storage rule in force (R54) and, for each stored symbol, the newest stored
// Tiingo bar and whether it is current; when each source (Tiingo, Finnhub, Alpha Vantage) last answered; and how
// many Tiingo requests the server made in the last hour and day (acceptance A4), kept across restarts in
// provider_events (R3). Reading it makes no requests to the sources.

import { connectToDatabase } from '@/database/mongoose';
import { fillModel } from '@/database/models/ledger.model';
import { providerEventModel } from '@/database/models/provider-event.model';
import { marketBarStatusModel, type BarFailureReason } from '@/database/models/market-bar-status.model';
import { watchlistModel } from '@/database/models/watchlist.model';
import { getStoredLatest, getStoreState, type StoreOrigin } from '@/lib/market/daily-bars';
import { readPolicySymbols } from '@/lib/policy-store';
import { assessFreshness } from '@/lib/market/freshness';
import { getProviderHealth, type DataProvider, type ProviderHealth } from '@/lib/market/provider-health';
import { getTiingoUsage, restoreTiingoBudget } from '@/lib/market/tiingo';
import type { TiingoPlan } from '@/lib/tiingo-plan';
import { envApiKey, readStoredKey, tiingoCredentialsFor } from '@/lib/secrets/api-keys';

// R18: the last failed request for the symbol, if it is newer than its last success; `requested` false = never asked
// Tiingo yet (it waits for the next fill run).
export type BarFailure = { reason: BarFailureReason; at: string };
// R54: origin = why it is stored; storedSince = first day stored; paused = stored once, no longer updated (plan switched
// to Starter, or off a Starter watchlist). state 'memory' = a watchlist symbol the cap left out: shown, not stored.
type StoreFacts = { origin?: StoreOrigin; storedSince?: string; paused?: boolean };
export type SymbolDataStatus =
    | ({ symbol: string; state: 'ok' | 'stale'; bars: number; lastDate: string; lastClose: number; fetchedAt: string; failure?: BarFailure } & StoreFacts)
    | ({ symbol: string; state: 'empty'; requested: boolean; failure?: BarFailure } & StoreFacts)
    | { symbol: string; state: 'memory' };

export type StorageSummary = {
    plan: TiingoPlan;
    cap: number;
    /** Symbols with bars in the store: kept up to date plus paused. */
    stored: number;
    /** Of the ones kept up to date, how many already have the last complete session. */
    updatedToday: number;
    /** The cap is reached: a new symbol is shown but not stored. */
    full: boolean;
};

type KeySource = 'user' | 'server' | 'none';

export type MarketDataStatus = {
    checkedAt: string;
    expected: string; // last complete session
    symbols: SymbolDataStatus[];
    storage: StorageSummary;
    health: Record<DataProvider, ProviderHealth>;
    tiingoUsage: { hour: number; day: number; hourlyBudget: number; dailyBudget: number; plan: TiingoPlan };
    keys: { tiingo: KeySource; alphavantage: KeySource; finnhub: 'server' | 'none' };
    /** R64: when the daily-bar fill (router crontab → /api/market/sync-bars) last ran; null = never in the last 30 days. */
    lastFillRunAt: string | null;
};

async function lastFillRun(): Promise<string | null> {
    try {
        const db = await connectToDatabase();
        const row = await providerEventModel(db).findOne({ provider: 'tiingo', job: 'sync-bars' }, { at: 1, _id: 0 }).sort({ at: -1 }).lean();
        return row ? new Date(row.at).toISOString() : null;
    } catch {
        return null;
    }
}

async function keySource(userId: string, provider: 'tiingo' | 'alphavantage'): Promise<KeySource> {
    const stored = await readStoredKey(userId, provider).catch(() => ({ state: 'none' as const }));
    return stored.state === 'ok' ? 'user' : envApiKey(provider) ? 'server' : 'none';
}

// The stored set is built from every account's ledger, watchlists and looks, so this card lists only the symbols that
// are this user's own (held, watched, looked at by them) or in this user's ETF basket: another account's never show up.
async function ownSymbols(userId: string): Promise<{ own: Set<string>; watched: Set<string> }> {
    try {
        const db = await connectToDatabase();
        const [held, watched, viewed] = await Promise.all([
            fillModel(db).distinct('symbol', { userId }) as Promise<string[]>,
            watchlistModel(db).distinct('symbol', { userId }) as Promise<string[]>,
            marketBarStatusModel(db).distinct('symbol', { viewedBy: userId }) as Promise<string[]>,
        ]);
        const up = (xs: string[]) => xs.map((s) => String(s).toUpperCase());
        return { own: new Set([...up(held), ...up(watched), ...up(viewed)]), watched: new Set(up(watched)) };
    } catch {
        return { own: new Set(), watched: new Set() };
    }
}

async function updatedToday(symbols: string[], expected: string): Promise<number> {
    if (!symbols.length) return 0;
    try {
        const db = await connectToDatabase();
        return await marketBarStatusModel(db).countDocuments({ symbol: { $in: symbols }, lastDate: { $gte: expected } });
    } catch {
        return 0;
    }
}

type BarStatus = { requested: boolean; failure?: BarFailure; origin?: StoreOrigin; storedSince?: string };
async function barStatuses(symbols: string[]): Promise<Record<string, BarStatus>> {
    const out: Record<string, BarStatus> = {};
    try {
        const db = await connectToDatabase();
        const rows = await marketBarStatusModel(db).find({ symbol: { $in: symbols } }, { _id: 0 }).lean();
        for (const r of rows) {
            const failedAt = r.lastError && r.lastErrorAt ? new Date(r.lastErrorAt) : null;
            const newer = failedAt && (!r.lastSuccessAt || failedAt > new Date(r.lastSuccessAt));
            out[r.symbol] = {
                requested: !!r.lastAttemptAt,
                ...(newer ? { failure: { reason: r.lastError!, at: failedAt!.toISOString() } } : {}),
                ...(r.origin ? { origin: r.origin } : {}),
                ...(r.storedSince ? { storedSince: new Date(r.storedSince).toISOString().slice(0, 10) } : {}),
            };
        }
    } catch { /* status only */ }
    return out;
}

export async function getMarketDataStatus(userId: string): Promise<MarketDataStatus> {
    const [state, mine, basket] = await Promise.all([getStoreState(), ownSymbols(userId), readPolicySymbols(userId)]);
    const isMine = (s: string) => mine.own.has(s) || basket.includes(s);
    const live = [...state.stored.keys()].filter(isMine);
    const paused = state.paused.filter(isMine);
    const listed = [...live, ...paused];
    const now = new Date();
    const expected = assessFreshness(null, now).expected;
    const [latest, tiingo, alphavantage, health, , notes, plan, fresh, lastFillRunAt] = await Promise.all([
        getStoredLatest(listed),
        keySource(userId, 'tiingo'),
        keySource(userId, 'alphavantage'),
        getProviderHealth(),
        restoreTiingoBudget(),
        barStatuses(listed),
        tiingoCredentialsFor(userId).then((c) => c.plan, () => 'starter' as const),
        updatedToday([...state.stored.keys()], expected),
        lastFillRun(),
    ]);
    const pausedSet = new Set(paused);
    const symbols: SymbolDataStatus[] = listed.map((symbol): SymbolDataStatus => {
        const l = latest[symbol];
        const note = notes[symbol];
        const facts: StoreFacts = {
            origin: pausedSet.has(symbol) ? note?.origin : state.stored.get(symbol),
            ...(note?.storedSince ? { storedSince: note.storedSince } : {}),
            ...(pausedSet.has(symbol) ? { paused: true } : {}),
        };
        const failure = note?.failure && !pausedSet.has(symbol) ? { failure: note.failure } : {};
        if (!l) return { symbol, state: 'empty', requested: !!note?.requested, ...failure, ...facts };
        const f = assessFreshness(l.date, now);
        return { symbol, state: f.stale ? 'stale' : 'ok', bars: l.count, lastDate: l.date, lastClose: l.close, fetchedAt: l.fetchedAt, ...failure, ...facts };
    });
    // This user's watchlist symbols the cap left out
    for (const s of state.overflow) if (mine.watched.has(s) && !pausedSet.has(s)) symbols.push({ symbol: s, state: 'memory' });
    const storage: StorageSummary = {
        plan: state.plan,
        cap: state.cap,
        stored: state.stored.size + state.paused.length,
        updatedToday: fresh,
        full: state.stored.size >= state.cap,
    };
    const finnhub = (process.env.FINNHUB_API_KEYS || process.env.FINNHUB_API_KEY || process.env.NEXT_PUBLIC_FINNHUB_API_KEY || '').trim() ? 'server' : 'none';
    return {
        checkedAt: now.toISOString(),
        expected,
        symbols,
        storage,
        health,
        tiingoUsage: getTiingoUsage(Date.now(), plan),
        keys: { tiingo, alphavantage, finnhub },
        lastFillRunAt,
    };
}
