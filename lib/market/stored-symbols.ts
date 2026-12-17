import 'server-only';
// R62: Profile's stored daily bars, a page at a time. Which symbols are this user's and why they are stored (R54), and
// whether each has a problem (nothing stored, stale, last request failed), come from one read of market_bar_status
// (its lastDate says how fresh each symbol is without touching the bars); only the 20 symbols of the open page then
// read their newest bar and bar count (getStoredLatest). With 2,000 stored symbols the old card read 4,000 bar queries
// and rendered every row on each Profile visit.

import { connectToDatabase } from '@/database/mongoose';
import { fillModel } from '@/database/models/ledger.model';
import { marketBarStatusModel, type BarFailureReason } from '@/database/models/market-bar-status.model';
import { watchlistModel } from '@/database/models/watchlist.model';
import { getStoredLatest, getStoreState, type StoreOrigin, type StoreState } from '@/lib/market/daily-bars';
import { readPolicySymbols } from '@/lib/policy-store';
import { assessFreshness } from '@/lib/market/freshness';

export type BarFailure = { reason: BarFailureReason; at: string };
// origin = why it is stored; storedSince = first day stored; paused = stored once, no longer updated (plan switched to
// Starter, or off a Starter watchlist). state 'memory' = a watchlist symbol the cap left out: shown, not stored.
type StoreFacts = { origin?: StoreOrigin; storedSince?: string; paused?: boolean };
export type SymbolDataStatus =
    | ({ symbol: string; state: 'ok' | 'stale'; bars: number; lastDate: string; lastClose: number; fetchedAt: string; failure?: BarFailure } & StoreFacts)
    | ({ symbol: string; state: 'empty'; requested: boolean; failure?: BarFailure } & StoreFacts)
    | { symbol: string; state: 'memory' };

export const BAR_FILTERS = ['all', 'held', 'basket', 'watchlist', 'viewed', 'paused', 'problems', 'memory'] as const;
export type BarFilter = (typeof BAR_FILTERS)[number];
export const BARS_PAGE_SIZE = 20;
export type BarCounts = Record<BarFilter, number>;

export type StoredSymbolsPage = {
    q: string;
    filter: BarFilter;
    /** 1-based, clamped to the pages there are */
    page: number;
    pages: number;
    /** Symbols matching filter and search */
    total: number;
    rows: SymbolDataStatus[];
    counts: BarCounts;
    /** Kept up to date (not paused, not memory-only), and of those how many have the last complete session */
    live: number;
    updated: number;
};

export type StoredSymbolsQuery = { q?: string; filter?: string; page?: number };

export const parseBarFilter = (raw: unknown): BarFilter => (BAR_FILTERS as readonly string[]).includes(String(raw)) ? (raw as BarFilter) : 'all';
/** A search is a piece of a ticker: letters, digits, dot and dash, at most 12. */
export const parseBarSearch = (raw: unknown): string => String(raw ?? '').toUpperCase().replace(/[^A-Z0-9.\-]/g, '').slice(0, 12);

type Entry = {
    symbol: string;
    kind: 'live' | 'paused' | 'memory';
    origin?: StoreOrigin;
    storedSince?: string;
    lastDate?: string;
    requested: boolean;
    failure?: BarFailure;
    problem: boolean;
};

// The stored set is built from every account's ledger, watchlists and looks, so only the symbols that are this user's
// own (held, watched, looked at by them) or in this user's ETF basket are listed: another account's never show up.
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

type Note = { requested: boolean; failure?: BarFailure; origin?: StoreOrigin; storedSince?: string; lastDate?: string };
async function readNotes(symbols: string[]): Promise<Map<string, Note>> {
    const out = new Map<string, Note>();
    if (!symbols.length) return out;
    try {
        const db = await connectToDatabase();
        const rows = await marketBarStatusModel(db).find(
            { symbol: { $in: symbols } },
            { _id: 0, symbol: 1, lastAttemptAt: 1, lastSuccessAt: 1, lastError: 1, lastErrorAt: 1, origin: 1, storedSince: 1, lastDate: 1 },
        ).lean();
        for (const r of rows) {
            const failedAt = r.lastError && r.lastErrorAt ? new Date(r.lastErrorAt) : null;
            const newer = failedAt && (!r.lastSuccessAt || failedAt > new Date(r.lastSuccessAt));
            out.set(r.symbol, {
                requested: !!r.lastAttemptAt,
                ...(newer ? { failure: { reason: r.lastError!, at: failedAt!.toISOString() } } : {}),
                // R73: a symbol stored from a grid source is listed with the looked-at ones (same rule, same filter)
                ...(r.origin ? { origin: r.origin === 'grid' ? 'viewed' as const : r.origin } : {}),
                ...(r.storedSince ? { storedSince: new Date(r.storedSince).toISOString().slice(0, 10) } : {}),
                ...(r.lastDate ? { lastDate: r.lastDate } : {}),
            });
        }
    } catch { /* status only */ }
    return out;
}

/** This user's symbols with why each is stored and whether it has a problem. No bars are read. */
export async function storedSymbolEntries(userId: string, now = new Date()): Promise<{ entries: Entry[]; expected: string; state: StoreState }> {
    const [state, mine, basket] = await Promise.all([getStoreState(), ownSymbols(userId), readPolicySymbols(userId)]);
    const isMine = (s: string) => mine.own.has(s) || basket.includes(s);
    const live = [...state.stored.keys()].filter(isMine);
    const pausedSet = new Set(state.paused.filter(isMine));
    const notes = await readNotes([...live, ...pausedSet]);
    const expected = assessFreshness(null, now).expected;
    const entries: Entry[] = [];
    // Most symbols share their newest date: work each date out once (assessFreshness walks the trading calendar, about
    // 65 µs a call; 2,000 calls were most of this tab's server time and failed the 500 ms check on CI)
    const staleByDate = new Map<string, boolean>();
    const staleOn = (d: string) => {
        let v = staleByDate.get(d);
        if (v === undefined) { v = assessFreshness(d, now).stale; staleByDate.set(d, v); }
        return v;
    };
    for (const symbol of [...live, ...pausedSet]) {
        const note = notes.get(symbol);
        const paused = pausedSet.has(symbol);
        const failure = !paused ? note?.failure : undefined;
        const stale = !note?.lastDate || staleOn(note.lastDate);
        entries.push({
            symbol,
            kind: paused ? 'paused' : 'live',
            origin: paused ? note?.origin : state.stored.get(symbol),
            ...(note?.storedSince ? { storedSince: note.storedSince } : {}),
            ...(note?.lastDate ? { lastDate: note.lastDate } : {}),
            requested: !!note?.requested,
            ...(failure ? { failure } : {}),
            problem: !paused && (stale || !!failure),
        });
    }
    // This user's watchlist symbols the cap left out
    for (const s of state.overflow) if (mine.watched.has(s) && !pausedSet.has(s)) entries.push({ symbol: s, kind: 'memory', requested: false, problem: false });
    return { entries, expected, state };
}

export function countEntries(entries: readonly Entry[]): BarCounts {
    const c: BarCounts = { all: 0, held: 0, basket: 0, watchlist: 0, viewed: 0, paused: 0, problems: 0, memory: 0 };
    for (const e of entries) {
        if (e.kind === 'memory') { c.memory++; continue; }
        c.all++;
        if (e.kind === 'paused') { c.paused++; continue; }
        // Each symbol counts once, under the origin R54 recorded for it
        if (e.origin) c[e.origin === 'grid' ? 'viewed' : e.origin]++;
        if (e.problem) c.problems++;
    }
    return c;
}

const matches = (e: Entry, filter: BarFilter) => {
    switch (filter) {
        case 'all': return e.kind !== 'memory';
        case 'memory': return e.kind === 'memory';
        case 'paused': return e.kind === 'paused';
        case 'problems': return e.problem;
        default: return e.kind === 'live' && e.origin === filter;
    }
};

/** Filter, search and sort (problems first, then by symbol); pure, so the order can be tested without a database. */
export function selectEntries(entries: readonly Entry[], filter: BarFilter, q: string): Entry[] {
    return entries
        .filter((e) => matches(e, filter) && (!q || e.symbol.includes(q)))
        .sort((a, b) => Number(b.problem) - Number(a.problem) || a.symbol.localeCompare(b.symbol));
}

export async function listStoredSymbolsFor(userId: string, query: StoredSymbolsQuery = {}, now = new Date()): Promise<{ page: StoredSymbolsPage; expected: string; state: StoreState }> {
    const filter = parseBarFilter(query.filter);
    const q = parseBarSearch(query.q);
    const { entries, expected, state } = await storedSymbolEntries(userId, now);
    const counts = countEntries(entries);
    const picked = selectEntries(entries, filter, q);
    const pages = Math.max(1, Math.ceil(picked.length / BARS_PAGE_SIZE));
    const page = Math.min(pages, Math.max(1, Math.floor(Number(query.page) || 1)));
    const slice = picked.slice((page - 1) * BARS_PAGE_SIZE, page * BARS_PAGE_SIZE);
    const latest = await getStoredLatest(slice.filter((e) => e.kind !== 'memory').map((e) => e.symbol));
    const rows = slice.map((e): SymbolDataStatus => {
        if (e.kind === 'memory') return { symbol: e.symbol, state: 'memory' };
        const facts: StoreFacts = {
            ...(e.origin ? { origin: e.origin } : {}),
            ...(e.storedSince ? { storedSince: e.storedSince } : {}),
            ...(e.kind === 'paused' ? { paused: true } : {}),
        };
        const failure = e.failure ? { failure: e.failure } : {};
        const l = latest[e.symbol];
        if (!l) return { symbol: e.symbol, state: 'empty', requested: e.requested, ...failure, ...facts };
        const f = assessFreshness(l.date, now);
        return { symbol: e.symbol, state: f.stale ? 'stale' : 'ok', bars: l.count, lastDate: l.date, lastClose: l.close, fetchedAt: l.fetchedAt, ...failure, ...facts };
    });
    const liveEntries = entries.filter((e) => e.kind === 'live');
    return {
        page: {
            q, filter, page, pages, total: picked.length, rows, counts,
            live: liveEntries.length,
            updated: liveEntries.filter((e) => !!e.lastDate && e.lastDate >= expected).length,
        },
        expected,
        state,
    };
}
