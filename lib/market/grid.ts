import { visibleEntries } from '@/lib/ledger/visible';
import 'server-only';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { getPortfolios } from '@/lib/portfolio';
// R73: the grid's server side. A source (an index through its ETF, any US ETF's holdings, the user's holdings, starred
// watchlist or a named list) becomes a list of symbols; their statistics come from market_period_stats (one query, no
// daily bars); only the page shown reads daily bars, cut to the range and down-sampled (B285). Symbols of a new source
// that have no numbers yet are stored (Power, R54 "looked at", origin 'grid'), filled in the background a few at a
// time inside Tiingo's hourly budget, and worked out one by one, so "ready n / N" grows as they finish (B282).

import { connectToDatabase } from '@/database/mongoose';
import { etfHoldingsModel } from '@/database/models/etf-holdings.model';
import { fillModel } from '@/database/models/ledger.model';
import { marketBarStatusModel } from '@/database/models/market-bar-status.model';
import { marketDailyBarModel } from '@/database/models/market-daily-bar.model';
import { marketPeriodStatsModel } from '@/database/models/market-period-stats.model';
import { watchlistModel } from '@/database/models/watchlist.model';
import { watchlistListModel } from '@/database/models/watchlist-list.model';
import { getEtfProfile, hasFinancialsSource } from '@/lib/actions/fundamentals.actions';
import { isUsEtp } from '@/lib/actions/finnhub.actions';
import { basketInForce } from '@/lib/market/is-fund';
import { ensureBars, forgetStoredSymbols, getStoreState, POWER_SYNC_CONCURRENCY, type RequestLimit } from '@/lib/market/daily-bars';
import { updateSymbolStats, withholdingRatesInUse } from '@/lib/market/period-stats';
import { readWithholding } from '@/lib/chart/store';
import { tiingoLimits, type TiingoPlan } from '@/lib/tiingo-plan';
import {
    GRID_SIZES, INDEX_SOURCES, cellPoints, clampPage, gridHoldings, isGridRange, isGridSort, needsPower, pageCount, pageSize, parseSource, readFrom, sortGrid, wKey,
    type CellPoint, type GridLine, type GridRange, type GridRow, type GridSize, type GridSort, type IndexSource, type ParsedSource, type RangeStats, type StatsBar,
} from '@/lib/chart/grid';

/** An ETF's holdings are fetched again after a week (Alpha Vantage free key: 25 requests a day). */
export const HOLDINGS_TTL_MS = 7 * 24 * 3600_000;

// ---- sources -------------------------------------------------------------------------------------------------------

export type SourceError = 'needsPower' | 'noAlphaVantage' | 'notEtf' | 'noHoldings' | 'notFound' | 'invalid';
export type ResolvedSource = { symbols: string[]; weights: Record<string, number> | null; skipped: number; asOf: string | null; error?: SourceError };

const empty = (error: SourceError): ResolvedSource => ({ symbols: [], weights: null, skipped: 0, asOf: null, error });

/** An ETF's holdings as grid symbols, from the week-old copy in etf_holdings or Alpha Vantage ETF_PROFILE (then kept).
 *  A failed fetch falls back to an older copy. */
export async function readEtfHoldings(etf: string, now = new Date()): Promise<ResolvedSource> {
    const db = await connectToDatabase();
    const Holdings = etfHoldingsModel(db);
    const kept = await Holdings.findOne({ etf }).lean();
    const fromDoc = (d: NonNullable<typeof kept>): ResolvedSource => ({
        symbols: d.holdings.map((h) => h.symbol), weights: Object.fromEntries(d.holdings.map((h) => [h.symbol, h.weight])), skipped: d.skipped, asOf: d.asOf ?? null,
    });
    if (kept && now.getTime() - new Date(kept.fetchedAt).getTime() < HOLDINGS_TTL_MS && kept.holdings.length) return fromDoc(kept);
    if (!(await hasFinancialsSource())) return kept?.holdings.length ? fromDoc(kept) : empty('noAlphaVantage');
    const profile = await getEtfProfile(etf);
    if (!profile) return kept?.holdings.length ? fromDoc(kept) : empty('noHoldings');
    // Option legs and cash lines have no chart: counted with the rows that have no ticker
    const rows = [
        ...profile.holdings.map((h) => ({ symbol: h.symbol, weight: h.weight })),
        ...profile.options.map((h) => ({ symbol: null, weight: h.weight })),
        ...profile.cash.map((h) => ({ symbol: null, weight: h.weight })),
    ];
    const { symbols, skipped } = gridHoldings(rows);
    if (!symbols.length) return kept?.holdings.length ? fromDoc(kept) : empty('noHoldings');
    await Holdings.updateOne({ etf }, { $set: { etf, asOf: profile.asOf, fetchedAt: now, holdings: symbols, skipped } }, { upsert: true });
    return { symbols: symbols.map((s) => s.symbol), weights: Object.fromEntries(symbols.map((s) => [s.symbol, s.weight])), skipped, asOf: profile.asOf };
}

/** Symbols held now in any of the user's Portfolios (fills summed per symbol, R60). */
async function heldNow(userId: string): Promise<string[]> {
    const db = await connectToDatabase();
    const rows = (await fillModel(db).aggregate([{ $match: { userId, ...await visibleEntries(userId), account: { $in: (await getPortfolios(userId)).map(p => p.id) }, effectiveDate: { $lte: nowInNewYork().date } } }, { $group: { _id: '$symbol', qty: { $sum: '$qty' } } }])) as { _id: string; qty: number }[];
    return rows.filter((r) => r.qty > 1e-9 && r._id).map((r) => String(r._id).toUpperCase()).sort();
}

export async function resolveSource(userId: string, source: ParsedSource, plan: TiingoPlan): Promise<ResolvedSource> {
    if (needsPower(source) && plan !== 'power') return empty('needsPower');
    const db = await connectToDatabase();
    switch (source.kind) {
        case 'index': return readEtfHoldings(source.etf);
        case 'etf': {
            const basket = await basketInForce().catch(() => [] as string[]);
            if (!basket.includes(source.etf) && !(await isUsEtp(source.etf))) return empty('notEtf');
            return readEtfHoldings(source.etf);
        }
        case 'held': return { symbols: await heldNow(userId), weights: null, skipped: 0, asOf: null };
        case 'star': {
            const rows = await watchlistModel(db).find({ userId }, { _id: 0, symbol: 1 }).sort({ addedAt: 1 }).lean();
            return { symbols: [...new Set(rows.map((r) => r.symbol.toUpperCase()))], weights: null, skipped: 0, asOf: null };
        }
        case 'list': {
            const list = await watchlistListModel(db).findOne({ _id: source.id, userId }, { symbols: 1 }).lean();
            if (!list) return empty('notFound');
            return { symbols: [...new Set(list.symbols.map((s) => s.symbol.toUpperCase()))], weights: null, skipped: 0, asOf: null };
        }
    }
}

export type GridMenu = {
    plan: TiingoPlan;
    /** Holdings counts of the indices already fetched once (null: not yet). */
    indexCounts: Record<IndexSource, number | null>;
    basket: string[];
    lists: { id: string; name: string; count: number }[];
};

async function readMenu(userId: string, plan: TiingoPlan): Promise<GridMenu> {
    const db = await connectToDatabase();
    const [basket, lists, held] = await Promise.all([
        basketInForce().catch(() => [] as string[]),
        watchlistListModel(db).find({ userId }, { name: 1, symbols: 1 }).sort({ createdAt: 1 }).lean(),
        etfHoldingsModel(db).find({ etf: { $in: Object.values(INDEX_SOURCES) } }, { _id: 0, etf: 1, holdings: 1 }).lean(),
    ]);
    const count = new Map(held.map((h) => [h.etf, h.holdings.length]));
    return {
        plan,
        indexCounts: Object.fromEntries(Object.entries(INDEX_SOURCES).map(([k, etf]) => [k, count.get(etf) ?? null])) as GridMenu['indexCounts'],
        basket,
        lists: lists.map((l) => ({ id: String(l._id), name: l.name, count: l.symbols.length })),
    };
}

// ---- background fill -----------------------------------------------------------------------------------------------

const queue = new Set<string>();
// Taken by the running fill: not queued again by the grid's next read while it works on them
const taken = new Set<string>();
let filling: Promise<void> | null = null;
/** A symbol a fill reached that still has no numbers (Tiingo has no bars for it, fewer than two bars, a failed or
 *  throttled request): not queued, nor stored again, for an hour. Without this the grid's next read (every 8 s while
 *  `filling`) started a new fill for the same symbols, so the grid polled for as long as it was open and a symbol
 *  Tiingo doesn't know was stored, forgotten and stored again on every read. */
export const GAVE_UP_MS = 3600_000;
const gaveUp = new Map<string, number>();
/** After a fill stopped by Tiingo's budget or a 429 / bad key: no new fill before this (the grid's reads keep coming). */
export const FILL_PAUSE_MS = 5 * 60_000;
let pausedUntil = 0;
const waiting = (s: string, now: number) => {
    const t = gaveUp.get(s);
    if (t === undefined) return false;
    if (now - t < GAVE_UP_MS) return true;
    gaveUp.delete(s);
    return false;
};

/** Whether a fill is running (the grid asks again every few seconds while it is). */
export const gridFilling = () => filling !== null;

/**
 * Stores what a source needs (Power: symbols not stored yet start being stored as "looked at" from the grid, up to the
 * cap), then fills their bars a few at a time and works out each symbol's numbers as soon as its bars are in. Symbols
 * outside the stored set (Starter past 30, Power past the cap) are left out: they stay "not ready". Returns at once.
 */
export async function startGridFill(all: readonly string[], now = new Date()): Promise<void> {
    if (filling === null && now.getTime() < pausedUntil) return;
    const symbols = all.filter((s) => !waiting(s, now.getTime()));
    if (!symbols.length) return;
    let state = await getStoreState();
    if (state.plan === 'power') {
        const room = Math.max(0, state.cap - state.stored.size);
        const add = symbols.filter((s) => !state.stored.has(s)).slice(0, room);
        if (add.length) {
            const db = await connectToDatabase();
            const Status = marketBarStatusModel(db);
            await Status.bulkWrite(add.map((symbol) => ({ updateOne: { filter: { symbol }, update: { $setOnInsert: { symbol } }, upsert: true } })), { ordered: false });
            await Status.updateMany({ symbol: { $in: add }, storedSince: null }, { $set: { storedSince: now, origin: 'grid' } });
            forgetStoredSymbols();
            state = await getStoreState();
        }
    }
    for (const s of symbols) if (state.stored.has(s) && !taken.has(s)) queue.add(s);
    if (!filling && queue.size) {
        filling = runFill(state.plan).catch((e) => console.warn('[grid] fill failed', e instanceof Error ? e.message : e)).finally(() => { filling = null; });
    }
}

async function runFill(plan: TiingoPlan) {
    const rates = await withholdingRatesInUse();
    const limit: RequestLimit = { left: tiingoLimits(plan).syncMaxRequests, background: true };
    let stop = false;
    const work = async () => {
        while (!stop && queue.size) {
            const s = queue.values().next().value as string;
            queue.delete(s);
            taken.add(s);
            try {
                const r = await ensureBars(s, limit);
                if (r.status === 'budget') { stop = true; pausedUntil = Date.now() + FILL_PAUSE_MS; continue; }
                if (r.status === 'failed' && (r.reason === 'rateLimited' || r.reason === 'invalidKey')) { stop = true; pausedUntil = Date.now() + FILL_PAUSE_MS; continue; }
                if (!(await updateSymbolStats(s, rates))) gaveUp.set(s, Date.now());
            } catch (e) {
                gaveUp.set(s, Date.now());
                console.warn('[grid] fill failed', s, e instanceof Error ? e.message : e);
            }
        }
    };
    await Promise.all(Array.from({ length: plan === 'power' ? POWER_SYNC_CONCURRENCY : 1 }, work));
    // What a stopped run didn't reach waits for the next grid read or the nightly sync-bars
    queue.clear();
    taken.clear();
}

// ---- one page ------------------------------------------------------------------------------------------------------

export type GridQuery = { source: string; range: GridRange; sort: GridSort; dir: 'asc' | 'desc'; size: GridSize; line: GridLine; page: number };

export type GridCell = {
    symbol: string;
    weight: number | null;
    lastClose: number | null;
    asOf: string | null;
    stats: RangeStats | null;
    ready: boolean;
    points: CellPoint[];
};

export type GridPage = {
    query: GridQuery;
    menu: GridMenu;
    total: number;
    ready: number;
    skipped: number;
    holdingsAsOf: string | null;
    page: number;
    pages: number;
    cells: GridCell[];
    filling: boolean;
    error?: SourceError;
};

/** A query from the browser, checked; anything odd falls back to the defaults. */
export function parseGridQuery(raw: unknown): GridQuery {
    const q = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const size = (GRID_SIZES as readonly number[]).includes(q.size as number) ? (q.size as GridSize) : 3;
    return {
        source: typeof q.source === 'string' && parseSource(q.source) ? q.source : 'star',
        range: isGridRange(q.range) ? q.range : '1y',
        sort: isGridSort(q.sort) ? q.sort : 'ret',
        dir: q.dir === 'asc' ? 'asc' : 'desc',
        size,
        line: q.line === 'pre' || q.line === 'price' ? q.line : 'post',
        page: typeof q.page === 'number' && Number.isFinite(q.page) ? Math.max(0, Math.floor(q.page)) : 0,
    };
}

/** Reads the page's daily bars only (one query for its 4 to 16 symbols), from the range's start. Exported for the test
 *  that checks no other symbol's bars are read (B285). */
export async function readPageBars(symbols: readonly string[], since: string): Promise<Map<string, StatsBar[]>> {
    const out = new Map<string, StatsBar[]>(symbols.map((s) => [s, []]));
    if (!symbols.length) return out;
    const db = await connectToDatabase();
    const rows = (await marketDailyBarModel(db)
        .find({ symbol: { $in: [...symbols] }, date: { $gte: since } }, { _id: 0, symbol: 1, date: 1, open: 1, high: 1, low: 1, close: 1, divCash: 1, splitFactor: 1, volume: 1 })
        .sort({ symbol: 1, date: 1 })
        .lean()) as unknown as (StatsBar & { symbol: string })[];
    for (const r of rows) out.get(r.symbol)?.push({ ...r, divCash: r.divCash || 0, splitFactor: r.splitFactor || 1 });
    return out;
}

export async function readGridPage(userId: string, query: GridQuery): Promise<GridPage> {
    const state = await getStoreState();
    const plan = state.plan;
    const source = parseSource(query.source)!;
    const [menu, resolved, w] = await Promise.all([readMenu(userId, plan), resolveSource(userId, source, plan), readWithholding(userId)]);
    const base = { query, menu, skipped: resolved.skipped, holdingsAsOf: resolved.asOf, filling: gridFilling() };
    if (resolved.error) return { ...base, total: 0, ready: 0, page: 0, pages: 1, cells: [], error: resolved.error };

    const wk = wKey(w);
    const db = await connectToDatabase();
    const docs = await marketPeriodStatsModel(db)
        .find({ symbol: { $in: resolved.symbols } }, { _id: 0, symbol: 1, asOf: 1, lastClose: 1, [`byW.${wk}`]: 1 })
        .lean();
    const bySymbol = new Map(docs.map((d) => [d.symbol, d]));
    const isReady = (s: string) => !!bySymbol.get(s)?.byW?.[wk];
    const rows: GridRow[] = resolved.symbols.map((symbol) => ({
        symbol, weight: resolved.weights?.[symbol] ?? null, stats: bySymbol.get(symbol)?.byW?.[wk]?.[query.range] ?? null,
    }));
    const ready = resolved.symbols.filter(isReady).length;
    const sort: GridSort = query.sort === 'weight' && !resolved.weights ? 'ret' : query.sort;
    const ordered = sortGrid(rows, sort, query.dir, query.line);
    const page = clampPage(query.page, ordered.length, query.size);
    const shown = ordered.slice(page * pageSize(query.size), (page + 1) * pageSize(query.size));

    const lastDates = shown.map((r) => bySymbol.get(r.symbol)?.asOf).filter((d): d is string => !!d);
    const newest = lastDates.length ? lastDates.reduce((a, b) => (a > b ? a : b)) : new Date().toISOString().slice(0, 10);
    const bars = await readPageBars(shown.map((r) => r.symbol), readFrom(query.range, newest));
    const cells: GridCell[] = shown.map((r) => {
        const doc = bySymbol.get(r.symbol);
        return {
            symbol: r.symbol, weight: r.weight, lastClose: doc?.lastClose ?? null, asOf: doc?.asOf ?? null, stats: r.stats, ready: isReady(r.symbol),
            points: cellPoints(bars.get(r.symbol) ?? [], w, query.range),
        };
    });

    // Symbols without numbers yet (a new source, or a withholding rate just changed): fill them in the background
    if (ready < resolved.symbols.length) {
        await startGridFill(resolved.symbols.filter((s) => !isReady(s))).catch((e) => console.warn('[grid] fill not started', e instanceof Error ? e.message : e));
    }
    return { ...base, query: { ...query, sort }, total: ordered.length, ready, page, pages: pageCount(ordered.length, query.size), cells, filling: gridFilling() };
}

// Tests only
export function resetGridState() {
    queue.clear();
    taken.clear();
    gaveUp.clear();
    pausedUntil = 0;
    filling = null;
}
