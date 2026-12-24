// R28/R30: what a chart draws, as plain data. lib/chart/series.ts makes the numbers; this file picks the window, the
// interval and the lines, and turns ledger and calendar facts into markers. The drawing component
// (components/chart/PriceChart.tsx) only renders a ChartSpec, so everything here is testable without a canvas.

import { addDays } from '@/lib/nyse-calendar';
import { rebase, resample, weekKey, type Band, type ChartPoint, type DividendMarker, type Interval, type SplitMarker } from '@/lib/chart/series';

export type Basis = 'post' | 'pre' | 'price';
export type LineKind = 'trPost' | 'trPre' | 'price' | 'compare';
export type LineSpec = { id: string; kind: LineKind; label: string; data: { time: string; value: number }[]; main: boolean };
export type MarkerKind = 'buy' | 'dividend' | 'split' | 'event' | 'earnings' | 'high52' | 'low52';
export type MarkerSpec = { time: string; kind: MarkerKind; price?: number; text: string };
export type PriceLineSpec = { kind: 'avgCost' | 'limit' | 'prevClose'; price: number; label: string };
export type CandleSpec = { time: string; open: number; high: number; low: number; close: number };
export type BandSpec = { upper: { time: string; value: number }[]; lower: { time: string; value: number }[]; estimated: boolean };

export type ChartSpec = {
    interval: Interval;
    logScale: boolean;
    percent: boolean; // values are % changes from the window start (comparison)
    lines: LineSpec[];
    candles: CandleSpec[] | null;
    markers: MarkerSpec[];
    priceLines: PriceLineSpec[];
    band: BandSpec | null;
};

export type DecisionRange = 'held' | '1y' | '5y' | 'all';
export const DECISION_RANGES: DecisionRange[] = ['held', '1y', '5y', 'all'];
export const LOG_SCALE_YEARS = 3;

/** Where a window starts: "held" = 3 months before the first buy (5 years back without any). */
export function windowStart(range: DecisionRange | '3y' | '1m' | '6m' | '10y', lastDate: string, firstFill: string | null): string | null {
    switch (range) {
        case 'held': return firstFill ? addDays(firstFill, -91) : addDays(lastDate, -365 * 5);
        case '1m': return addDays(lastDate, -31);
        case '6m': return addDays(lastDate, -183);
        case '1y': return addDays(lastDate, -365);
        case '3y': return addDays(lastDate, -1096);
        case '5y': return addDays(lastDate, -365 * 5 - 1);
        case '10y': return addDays(lastDate, -365 * 10 - 2);
        case 'all': return null;
    }
}

const spanYears = (points: readonly { date: string }[]) =>
    points.length < 2 ? 0 : (Date.parse(points[points.length - 1].date) - Date.parse(points[0].date)) / (365.25 * 86_400_000);

/** Where each marker is drawn: the chart point of its period (the week or month holding it; on a daily chart the
 *  first session on or after it), or null when the date is outside the window. */
export function snapper(dates: readonly string[], interval: Interval): (date: string) => string | null {
    const key = interval === 'week' ? weekKey : interval === 'month' ? (d: string) => d.slice(0, 7) : null;
    if (key) {
        const byKey = new Map(dates.map((d) => [key(d), d]));
        return (date) => byKey.get(key(date)) ?? null;
    }
    return (date) => {
        if (!dates.length || date < dates[0] || date > dates[dates.length - 1]) return null;
        let lo = 0;
        let hi = dates.length - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (dates[mid] < date) lo = mid + 1; else hi = mid;
        }
        return dates[lo];
    };
}

export type DecisionInput = {
    points: ChartPoint[];
    withholding: number;
    fills: { date: string; qty: number; price: number; account: string }[];
    avgCost: number | null;
    dividends: DividendMarker[];
    splits: SplitMarker[];
    events: { date: string; type: string }[];
    earnings: string[];
    band: Band | null;
};

export type DecisionLabels = {
    trPost: string; trPre: string; price: string; avgCost: string; limit: (i: number, n: number) => string;
    buy: (n: number) => string; dividend: string; split: (ratio: number) => string; event: (type: string) => string; earnings: string;
};

/**
 * The decision chart (R28): weekly; the after-tax total return as the main line (or before tax) with the price as a
 * thin line; buys, average cost, ex-dates, splits, confirmed events and earnings on the price line; this week's limit
 * (from the order card, never worked out again here) and the 20-session normal range after the last close.
 */
export function decisionSpec(input: DecisionInput, opts: { range: DecisionRange; basis: 'post' | 'pre'; limits: number[]; labels: DecisionLabels }): ChartSpec {
    const last = input.points[input.points.length - 1]?.date ?? '';
    const from = windowStart(opts.range, last, input.fills[0]?.date ?? null);
    const daily = rebase(input.points, from);
    const interval: Interval = 'week';
    const pts = resample(daily, interval);
    const dates = pts.map((p) => p.date);
    const L = opts.labels;
    const main: LineSpec = opts.basis === 'post'
        ? { id: 'trPost', kind: 'trPost', label: L.trPost, data: pts.map((p) => ({ time: p.date, value: p.trPost })), main: true }
        : { id: 'trPre', kind: 'trPre', label: L.trPre, data: pts.map((p) => ({ time: p.date, value: p.trPre })), main: true };
    const price: LineSpec = { id: 'price', kind: 'price', label: L.price, data: pts.map((p) => ({ time: p.date, value: p.price })), main: false };

    const markers: MarkerSpec[] = [];
    const snap = snapper(dates, interval);
    const buysAt = new Map<string, { qty: number; price: number }[]>();
    for (const f of input.fills) {
        const t = snap(f.date);
        if (t) buysAt.set(t, [...(buysAt.get(t) ?? []), f]);
    }
    for (const [time, list] of buysAt) {
        const qty = list.reduce((s, f) => s + f.qty, 0);
        const avg = list.reduce((s, f) => s + f.qty * f.price, 0) / qty;
        markers.push({ time, kind: 'buy', price: avg, text: L.buy(list.length) });
    }
    const add = (date: string, kind: MarkerKind, text: string) => {
        const time = snap(date);
        if (time && !markers.some((m) => m.time === time && m.kind === kind)) markers.push({ time, kind, text });
    };
    for (const d of input.dividends) add(d.date, 'dividend', L.dividend);
    for (const s of input.splits) add(s.date, 'split', L.split(s.ratio));
    for (const e of input.events) add(e.date, 'event', L.event(e.type));
    for (const e of input.earnings) if (e <= last) add(e, 'earnings', L.earnings);
    markers.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));

    const priceLines: PriceLineSpec[] = [];
    if (input.avgCost && input.avgCost > 0) priceLines.push({ kind: 'avgCost', price: input.avgCost, label: L.avgCost });
    opts.limits.forEach((p, i) => priceLines.push({ kind: 'limit', price: p, label: L.limit(i + 1, opts.limits.length) }));

    const band: BandSpec | null = input.band ? {
        upper: [{ time: input.band.from, value: input.band.close }, ...input.band.points.map((b) => ({ time: b.date, value: b.upper }))],
        lower: [{ time: input.band.from, value: input.band.close }, ...input.band.points.map((b) => ({ time: b.date, value: b.lower }))],
        estimated: input.band.estimated,
    } : null;

    return { interval, logScale: spanYears(pts) > LOG_SCALE_YEARS, percent: false, lines: [main, price], candles: null, markers, priceLines, band };
}

/** "Since held": price change, after-tax total return and distributions received, from the first buy's close. */
export function heldSince(points: readonly ChartPoint[], firstFill: string | null): { from: string; price: number; trPost: number } | null {
    if (!firstFill) return null;
    const win = rebase(points, firstFill);
    if (win.length < 2) return null;
    const a = win[0];
    const b = win[win.length - 1];
    return { from: a.date, price: b.price / a.price - 1, trPost: b.trPost / a.trPost - 1 };
}

export type WatchRange = 'held' | '3y' | '1m' | '6m' | '1y' | '5y' | '10y' | 'all';
export const WATCH_RANGES: WatchRange[] = ['1m', '6m', '1y', '3y', '5y', '10y', 'all', 'held'];
/** Unlike the decision chart, the watch holding range starts at the first recorded buy. */
export function watchWindowStart(range: WatchRange, lastDate: string, firstBuy?: string | null): string | null {
    return range === 'held' ? firstBuy ?? windowStart('1y', lastDate, null) : windowStart(range, lastDate, null);
}
export const INTERVALS: Interval[] = ['day', 'week', 'month'];

export type WatchInput = Pick<DecisionInput, 'points' | 'dividends' | 'splits' | 'events' | 'earnings'> & { firstBuy?: string | null };
export type WatchLabels = Pick<DecisionLabels, 'trPost' | 'trPre' | 'price' | 'dividend' | 'split' | 'event' | 'earnings'> & { high52?: string; low52?: string };

/** The interval a range opens on: daily up to a year, weekly to ten years, monthly beyond. */
export const defaultInterval = (range: WatchRange): Interval =>
    range === 'held' || range === '1m' || range === '6m' || range === '1y' ? 'day' : range === 'all' ? 'month' : 'week';

/**
 * The watch chart (R29/R30): one symbol over a long span, as after-tax total return, before-tax total return or the
 * price (candles only for the price). Ex-dates, splits, confirmed events and earnings as markers. Nothing from the
 * plan: no buys, average cost, limit or normal range.
 */
export function watchSpec(input: WatchInput, opts: { range: WatchRange; interval: Interval; line: Basis; candles: boolean; labels: WatchLabels; markers?: Readonly<Record<string, boolean>> }): ChartSpec {
    const last = input.points[input.points.length - 1]?.date ?? '';
    const daily = rebase(input.points, watchWindowStart(opts.range, last, input.firstBuy));
    const pts = resample(daily, opts.interval);
    const L = opts.labels;
    const candles = opts.line === 'price' && opts.candles;
    const kind: LineKind = opts.line === 'post' ? 'trPost' : opts.line === 'pre' ? 'trPre' : 'price';
    const lines: LineSpec[] = candles ? [] : [{
        id: kind, kind, label: kind === 'trPost' ? L.trPost : kind === 'trPre' ? L.trPre : L.price, main: true,
        data: pts.map((p) => ({ time: p.date, value: kind === 'trPost' ? p.trPost : kind === 'trPre' ? p.trPre : p.price })),
    }];
    const markers: MarkerSpec[] = [];
    const snap = snapper(pts.map((p) => p.date), opts.interval);
    const add = (date: string, k: MarkerKind, text: string) => {
        const time = snap(date);
        if (time && !markers.some((m) => m.time === time && m.kind === k)) markers.push({ time, kind: k, text });
    };
    // R79: the markers menu (watchLayout.markers); 52-week highs and lows start off (an uptrend makes dozens a year)
    const on = (k: string) => markerShown(opts.markers ?? {}, k);
    if (on('dividend')) for (const d of input.dividends) add(d.date, 'dividend', L.dividend);
    if (on('split')) for (const s of input.splits) add(s.date, 'split', L.split(s.ratio));
    if (on('event')) for (const e of input.events) add(e.date, 'event', L.event(e.type));
    if (on('earnings')) for (const e of input.earnings) if (e <= last) add(e, 'earnings', L.earnings);
    if (L.high52 && L.low52 && (on('high52') || on('low52'))) {
        const first = pts[0]?.date ?? '';
        const hl = newHighLows(input.points);
        if (on('high52')) for (const d of hl.highs) if (d >= first) add(d, 'high52', L.high52);
        if (on('low52')) for (const d of hl.lows) if (d >= first) add(d, 'low52', L.low52);
    }
    markers.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    return {
        interval: opts.interval,
        logScale: spanYears(pts) > LOG_SCALE_YEARS,
        percent: false,
        lines,
        candles: candles ? pts.map((p) => ({ time: p.date, open: p.open, high: p.high, low: p.low, close: p.price })) : null,
        markers,
        priceLines: [],
        band: null,
    };
}

export const MAX_COMPARE = 4;
export type CompareSeries = { symbol: string; points: ChartPoint[] };

/** The daily windows of several symbols over `range`, cut to a common first date so every line starts together. */
export function compareWindows(series: readonly CompareSeries[], range: WatchRange, firstBuy?: string | null): { symbol: string; window: ChartPoint[] }[] {
    const usable = series.filter((s) => s.points.length > 1);
    if (!usable.length) return [];
    const last = usable.map((s) => s.points[s.points.length - 1].date).reduce((a, b) => (a > b ? a : b));
    let start = watchWindowStart(range, last, firstBuy) ?? '';
    for (const s of usable) if (s.points[0].date > start) start = s.points[0].date;
    return usable.map((s) => ({ symbol: s.symbol, window: rebase(s.points, start) })).filter((s) => s.window.length > 0);
}

/** R30: up to four symbols as after-tax total return, each starting at 0% on the same day. No markers. */
export function compareSpec(series: readonly CompareSeries[], opts: { range: WatchRange; interval: Interval }): ChartSpec {
    const lines: LineSpec[] = compareWindows(series.slice(0, MAX_COMPARE), opts.range).map(({ symbol, window }) => {
        // A week or month is drawn at its last session; the first day of the window is kept as the 0% start
        const pts = resample(window, opts.interval);
        if (pts[0].date !== window[0].date) pts.unshift(window[0]);
        const base = window[0].trPost;
        return { id: symbol, kind: 'compare', label: symbol, main: false, data: pts.map((p) => ({ time: p.date, value: (p.trPost / base - 1) * 100 })) };
    });
    return { interval: opts.interval, logScale: false, percent: true, lines, candles: null, markers: [], priceLines: [], band: null };
}

/** R79: markers shown unless switched off, except the 52-week highs and lows, which start off. */
export const MARKERS_OFF_BY_DEFAULT = ['high52', 'low52'];
export const markerShown = (markers: Readonly<Record<string, boolean>>, kind: string) => markers[kind] ?? !MARKERS_OFF_BY_DEFAULT.includes(kind);

/** R79: the days the close made a new 252-session high or low (needs a full 252 sessions before it). */
export function newHighLows(points: readonly { date: string; price: number }[], n = 252): { highs: string[]; lows: string[] } {
    const highs: string[] = [];
    const lows: string[] = [];
    for (let i = n - 1; i < points.length; i++) {
        let hi = -Infinity;
        let lo = Infinity;
        for (let j = i - n + 1; j < i; j++) { hi = Math.max(hi, points[j].price); lo = Math.min(lo, points[j].price); }
        if (points[i].price > hi) highs.push(points[i].date);
        if (points[i].price < lo) lows.push(points[i].date);
    }
    return { highs, lows };
}

/** R74: A ÷ B for exactly two compared symbols, on their common days, after-tax total return (the compare line),
 *  started at 1.00. A reading of relative strength only: nothing from it goes into any review statistic. */
export function ratioSpec(series: readonly CompareSeries[], opts: { range: WatchRange; interval: Interval; label: string }): ChartSpec | null {
    if (series.length !== 2) return null;
    const w = compareWindows(series, opts.range);
    if (w.length !== 2) return null;
    const b = new Map(w[1].window.map((p) => [p.date, p.trPost]));
    const daily = w[0].window.filter((p) => (b.get(p.date) ?? 0) > 0).map((p) => ({ ...p, ratio: p.trPost / b.get(p.date)! }));
    if (daily.length < 2) return null;
    const base = daily[0].ratio;
    const byDate = new Map(daily.map((p) => [p.date, p.ratio / base]));
    const pts = resample(daily, opts.interval);
    if (pts[0].date !== daily[0].date) pts.unshift(daily[0]);
    const data = pts.map((p) => ({ time: p.date, value: byDate.get(p.date)! }));
    return {
        interval: opts.interval, logScale: false, percent: false, candles: null, markers: [], band: null,
        lines: [{ id: 'ratio', kind: 'compare', label: opts.label, main: true, data }],
        priceLines: [{ kind: 'prevClose', price: 1, label: '1.00' }],
    };
}
