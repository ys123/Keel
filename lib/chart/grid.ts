// R73: the watch page's grid ("Lots of Charts"), the pure part: the ranges, which interval each range draws, the
// period statistics stored in market_period_stats, the order of the grid and the points one cell draws. No database:
// lib/market/period-stats.ts and lib/market/grid.ts read and write; components/chart/GridView.tsx draws.

import { addDays } from '@/lib/nyse-calendar';
import { buildSeries, splitAdjusted, weekKey, type ChartPoint, type Interval, type SeriesBar } from '@/lib/chart/series';
import { maxDrawdown, volatility } from '@/lib/chart/stats';
import { WITHHOLDING_OPTIONS } from '@/lib/chart/series';

// ---- ranges ------------------------------------------------------------------------------------------------------

/** Month to date, 1 month, quarter to date, 3 months, 6 months, year to date, 1, 3, 5 and 10 years (all open, R73). */
export const GRID_RANGES = ['mtd', '1m', 'qtd', '3m', '6m', 'ytd', '1y', '3y', '5y', '10y'] as const;
export type GridRange = (typeof GRID_RANGES)[number];
export const isGridRange = (v: unknown): v is GridRange => typeof v === 'string' && (GRID_RANGES as readonly string[]).includes(v);

/** Three years and more draw weekly bars, ten years monthly: about 150 points a cell at most. */
export const gridInterval = (range: GridRange): Interval => (range === '10y' ? 'month' : range === '3y' || range === '5y' ? 'week' : 'day');

const ROLLING_DAYS: Partial<Record<GridRange, number>> = { '1m': 31, '3m': 92, '6m': 183, '1y': 365, '3y': 365 * 3 + 1, '5y': 365 * 5 + 1, '10y': 365 * 10 + 2 };

/**
 * Where a range's window starts, given the newest bar's date. Rolling ranges (1 month … 10 years): the first session on
 * or after the date that far back (the same rule as the watch chart, lib/chart/spec.ts windowStart). To-date ranges:
 * `toDate` is the first day of the month, quarter or year; the window's base is the last close before it, so "this
 * month" counts the first day's move.
 */
export function gridWindow(range: GridRange, last: string): { from: string; toDate: boolean } {
    const days = ROLLING_DAYS[range];
    if (days) return { from: addDays(last, -days), toDate: false };
    const y = last.slice(0, 4);
    const m = Number(last.slice(5, 7));
    if (range === 'mtd') return { from: `${last.slice(0, 7)}-01`, toDate: true };
    if (range === 'qtd') return { from: `${y}-${String(Math.floor((m - 1) / 3) * 3 + 1).padStart(2, '0')}-01`, toDate: true };
    return { from: `${y}-01-01`, toDate: true };
}

/** The daily points of a range's window: from the window's first session (rolling) or from the last close before it
 *  (to date). Empty when the history doesn't reach back to the window (a fund listed last month has no 1-year window). */
export function windowPoints<T extends { date: string }>(points: readonly T[], range: GridRange): T[] {
    if (points.length < 2) return [];
    const last = points[points.length - 1].date;
    const { from, toDate } = gridWindow(range, last);
    let i = points.findIndex((p) => p.date >= from);
    if (i < 0) return [];
    if (toDate) {
        if (i === 0) return []; // no close before the period: no base
        i -= 1;
    } else if (i === 0 && points[0].date > addDays(from, 7)) {
        return []; // history starts well after the window: not a full window
    }
    return points.slice(i);
}

/** Calendar days before `from` the bars of a window are read from: the base close of a to-date range and the previous
 *  window of the volume change. */
export function readFrom(range: GridRange, last: string): string {
    const { from } = gridWindow(range, last);
    const days = (Date.parse(last) - Date.parse(from)) / 86_400_000;
    return addDays(from, -Math.ceil(days) - 10);
}

// ---- period statistics (market_period_stats) ---------------------------------------------------------------------

/** One range's numbers for one withholding rate. Fractions: -0.12 = -12%. */
export type RangeStats = {
    /** Total return over the window: after tax, before tax, price only. */
    ret: number; retPre: number; retPrice: number;
    /** The last value against the window's highest, on the same three lines (≤ 0). */
    hi: number; hiPre: number; hiPrice: number;
    /** Deepest fall from a running high on the after-tax line (≤ 0; 0 when it never fell). */
    maxDd: number;
    /** Annualized volatility of daily log returns, after-tax line; null with fewer than ten returns. */
    vol: number | null;
    /** Average daily volume over the window ÷ the same over the window before it, minus 1; null without volume. */
    volChange: number | null;
};

export type SymbolStats = {
    asOf: string;
    lastClose: number;
    /** Per withholding key (wKey) and range; a range is missing when the history is too short for it. */
    byW: Record<string, Partial<Record<GridRange, RangeStats>>>;
};

/** The stored key of a withholding rate: 0.3 → "w30" (a dot can't be in a Mongo field name). */
export const wKey = (w: number) => `w${Math.round(w * 100)}`;
export const ALL_W_KEYS = WITHHOLDING_OPTIONS.map(wKey);

export type StatsBar = SeriesBar & { volume?: number | null };

const fromHigh = (values: readonly number[]) => {
    const max = Math.max(...values);
    return max > 0 ? values[values.length - 1] / max - 1 : 0;
};

/** Volume per bar restated in today's shares like the price (before a 4:1 split, four times the count); null where a
 *  bar has none. `sorted`: oldest first, positive closes. */
function restatedVolumes(sorted: readonly StatsBar[]): (number | null)[] {
    const adj = splitAdjusted(sorted);
    return sorted.map((b, i) => (typeof b.volume === 'number' && b.volume >= 0 ? b.volume * (adj[i].close > 0 ? b.close / adj[i].close : 1) : null));
}

function volumeChange(dates: readonly string[], volumes: readonly (number | null)[], window: readonly { date: string }[]): number | null {
    if (window.length < 2) return null;
    const n = window.length;
    const idx = dates.indexOf(window[0].date);
    const end = dates.indexOf(window[n - 1].date);
    if (idx < n || end < idx) return null; // no full previous window
    const avg = (xs: readonly (number | null)[]) => (xs.length && xs.every((v) => v !== null) ? (xs as number[]).reduce((s, v) => s + v, 0) / xs.length : null);
    const cur = avg(volumes.slice(idx, end + 1));
    const prev = avg(volumes.slice(idx - n, idx));
    return cur !== null && prev !== null && prev > 0 ? cur / prev - 1 : null;
}

/**
 * Every range's statistics of one symbol for the given withholding rates, from its stored daily bars (oldest first;
 * raw prices, Tiingo's divCash and splitFactor). The lines are R27's (lib/chart/series.ts buildSeries): splits restated,
 * distributions reinvested on the ex-date after withholding, so a split is no fall and a distribution no loss (B283).
 */
export function symbolStats(bars: readonly StatsBar[], rates: readonly number[]): SymbolStats | null {
    const sorted = [...bars].filter((b) => b.close > 0).sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    if (sorted.length < 2) return null;
    const last = sorted[sorted.length - 1];
    const dates = sorted.map((b) => b.date);
    const volumes = restatedVolumes(sorted);
    const byW: SymbolStats['byW'] = {};
    for (const w of new Set(rates)) {
        const points = buildSeries(sorted, w);
        const out: Partial<Record<GridRange, RangeStats>> = {};
        for (const range of GRID_RANGES) {
            const win = windowPoints(points, range);
            if (win.length < 2) continue;
            const a = win[0];
            const z = win[win.length - 1];
            out[range] = {
                ret: z.trPost / a.trPost - 1,
                retPre: z.trPre / a.trPre - 1,
                retPrice: z.price / a.price - 1,
                hi: fromHigh(win.map((p) => p.trPost)),
                hiPre: fromHigh(win.map((p) => p.trPre)),
                hiPrice: fromHigh(win.map((p) => p.price)),
                maxDd: maxDrawdown(win.map((p) => ({ date: p.date, value: p.trPost })))?.value ?? 0,
                vol: volatility(win.map((p) => p.trPost)),
                volChange: volumeChange(dates, volumes, win),
            };
        }
        byW[wKey(w)] = out;
    }
    return { asOf: last.date, lastClose: last.close, byW };
}

// ---- order ---------------------------------------------------------------------------------------------------------

export const GRID_SORTS = ['ret', 'hi', 'maxDd', 'vol', 'volChange', 'symbol', 'weight'] as const;
export type GridSort = (typeof GRID_SORTS)[number];
export const isGridSort = (v: unknown): v is GridSort => typeof v === 'string' && (GRID_SORTS as readonly string[]).includes(v);
export type GridLine = 'post' | 'pre' | 'price';

export type GridRow = { symbol: string; weight: number | null; stats: RangeStats | null };

/** The value a row is ordered by on the line shown (null sorts last either way). */
export function sortValue(row: GridRow, sort: GridSort, line: GridLine): number | string | null {
    const s = row.stats;
    switch (sort) {
        case 'symbol': return row.symbol;
        case 'weight': return row.weight;
        case 'ret': return s ? (line === 'pre' ? s.retPre : line === 'price' ? s.retPrice : s.ret) : null;
        case 'hi': return s ? (line === 'pre' ? s.hiPre : line === 'price' ? s.hiPrice : s.hi) : null;
        case 'maxDd': return s ? s.maxDd : null;
        case 'vol': return s?.vol ?? null;
        case 'volChange': return s?.volChange ?? null;
    }
}

/**
 * The grid's order: rows with statistics first (a symbol still being filled comes after every ready one, B282), then
 * by the value, ties by symbol so two pages never share or skip a row (B284). Rows without the value (no volume, a
 * window longer than the history) go after the ready rows that have one.
 */
export function sortGrid(rows: readonly GridRow[], sort: GridSort, dir: 'asc' | 'desc', line: GridLine): GridRow[] {
    const sign = dir === 'asc' ? 1 : -1;
    const tier = (r: GridRow) => (sort === 'symbol' ? 0 : r.stats ? (sortValue(r, sort, line) === null ? 1 : 0) : 2);
    return [...rows].sort((a, b) => {
        const ta = tier(a);
        const tb = tier(b);
        if (ta !== tb) return ta - tb;
        const va = sortValue(a, sort, line);
        const vb = sortValue(b, sort, line);
        if (va !== null && vb !== null && va !== vb) return (va < vb ? -1 : 1) * sign;
        return a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0;
    });
}

export const GRID_SIZES = [2, 3, 4] as const;
export type GridSize = (typeof GRID_SIZES)[number];
export const pageSize = (size: GridSize) => size * size;
export const pageCount = (total: number, size: GridSize) => Math.max(1, Math.ceil(total / pageSize(size)));
export const clampPage = (page: number, total: number, size: GridSize) => Math.min(Math.max(0, Math.floor(page) || 0), pageCount(total, size) - 1);

// ---- one cell's points ---------------------------------------------------------------------------------------------

/** What one cell draws per point: time, open, high, low, close (split-restated price), volume, the two total-return
 *  lines. Rounded: 16 cells of 250 points go to the browser. */
export type CellPoint = { t: string; o: number; h: number; l: number; c: number; v: number | null; post: number; pre: number };

const r4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** The window's points of one cell, at the range's interval (a week or month as its last session, open its first open,
 *  high and low its extremes, volume its sum). The total-return lines start at the window's first price. */
export function cellPoints(bars: readonly StatsBar[], w: number, range: GridRange): CellPoint[] {
    const sorted = [...bars].filter((b) => b.close > 0).sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    const points = buildSeries(sorted, w);
    const win = windowPoints(points, range);
    if (win.length < 2) return [];
    const vols = restatedVolumes(sorted);
    const volume = new Map(sorted.map((b, i) => [b.date, vols[i]] as const));
    const kPre = win[0].price / win[0].trPre;
    const kPost = win[0].price / win[0].trPost;
    const interval = gridInterval(range);
    const key = interval === 'week' ? weekKey : interval === 'month' ? (d: string) => d.slice(0, 7) : null;
    const out: CellPoint[] = [];
    let cur: CellPoint | null = null;
    let curKey = '';
    const at = (p: ChartPoint): CellPoint => ({ t: p.date, o: p.open, h: p.high, l: p.low, c: p.price, v: volume.get(p.date) ?? null, post: p.trPost * kPost, pre: p.trPre * kPre });
    for (const p of win) {
        const k = key ? key(p.date) : p.date;
        const x = at(p);
        if (cur && k === curKey) {
            cur = { ...x, o: cur.o, h: Math.max(cur.h, x.h), l: Math.min(cur.l, x.l), v: cur.v === null || x.v === null ? null : cur.v + x.v };
        } else {
            if (cur) out.push(cur);
            cur = x;
            curKey = k;
        }
    }
    if (cur) out.push(cur);
    return out.map((p) => ({ t: p.t, o: r4(p.o), h: r4(p.h), l: r4(p.l), c: r4(p.c), v: p.v === null ? null : Math.round(p.v), post: r4(p.post), pre: r4(p.pre) }));
}

// ---- sources -------------------------------------------------------------------------------------------------------

/** Index constituents through the ETF that tracks them (Alpha Vantage ETF_PROFILE holdings). */
export const INDEX_SOURCES = { qqq: 'QQQ', oef: 'OEF', spy: 'SPY', iwm: 'IWM' } as const;
export type IndexSource = keyof typeof INDEX_SOURCES;

/** What a stored source string names. 'basket:X' is the same as 'etf:X' (a basket fund's holdings). */
export type ParsedSource =
    | { kind: 'index'; key: IndexSource; etf: string }
    | { kind: 'etf'; etf: string }
    | { kind: 'held' }
    | { kind: 'star' }
    | { kind: 'list'; id: string };

const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/;

export function parseSource(raw: unknown): ParsedSource | null {
    if (typeof raw !== 'string') return null;
    if (raw in INDEX_SOURCES) return { kind: 'index', key: raw as IndexSource, etf: INDEX_SOURCES[raw as IndexSource] };
    if (raw === 'held') return { kind: 'held' };
    if (raw === 'star') return { kind: 'star' };
    const m = /^(etf|basket|list):(.{1,40})$/.exec(raw);
    if (!m) return null;
    if (m[1] === 'list') return /^[a-f0-9]{24}$/i.test(m[2]) ? { kind: 'list', id: m[2] } : null;
    const etf = m[2].toUpperCase();
    return TICKER.test(etf) ? { kind: 'etf', etf } : null;
}

/** Sources that need Tiingo Power: an index or ETF holds up to ~1,800 symbols, past Starter's 30 stored (B286). */
export const needsPower = (s: ParsedSource) => s.kind === 'index' || s.kind === 'etf';

export type HoldingRow = { symbol: string | null; weight: number };

/** An ETF's holdings as grid symbols: the rows with a ticker (n/a rows, e.g. Ferrovial, futures or cash, are skipped
 *  and counted, B281), one row per ticker (the larger weight), heaviest first. */
export function gridHoldings(rows: readonly HoldingRow[]): { symbols: { symbol: string; weight: number }[]; skipped: number } {
    const by = new Map<string, number>();
    let skipped = 0;
    for (const r of rows) {
        const s = typeof r.symbol === 'string' ? r.symbol.trim().toUpperCase().replace('/', '.') : '';
        if (!s || /^N\/?A$/.test(s) || !TICKER.test(s)) { skipped++; continue; }
        if (!by.has(s) || r.weight > by.get(s)!) by.set(s, r.weight);
    }
    const symbols = [...by.entries()].map(([symbol, weight]) => ({ symbol, weight })).sort((a, b) => b.weight - a.weight || (a.symbol < b.symbol ? -1 : 1));
    return { symbols, skipped };
}
