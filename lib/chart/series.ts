// R27: what the self-drawn charts plot, from stored Tiingo daily bars. Pure (no database), so the decision chart, the
// watch chart and the tests share it.
//
// Three lines, oldest first:
//   price  - the close, adjusted for splits only (a 4:1 split doesn't show as a 75% drop), not for distributions;
//   trPre  - total return: on each ex-date the whole cash distribution is reinvested at that day's close;
//   trPost - after US withholding: on an ex-date the ledger has a payment for (R47), the share actually kept (k, from
//            lib/review/withholding.ts); elsewhere divCash × (1 − w), w = the user's withholding rate.
// Both total-return lines start at the price of the first point, in the same dollars, so the gap between the price
// line and a total-return line is what the distributions added over the window.

import { addDays, dayOfWeek, nextTradingDay } from '@/lib/nyse-calendar';

export type SeriesBar = {
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    divCash: number;     // cash distribution per share on its ex-date, 0 otherwise
    splitFactor: number; // 4 on a 4:1 split's first day, 1 otherwise
    volume?: number | null; // R71: shares traded that day as reported then (not split-restated); null = not stored
};

export type ChartPoint = {
    date: string;
    open: number;
    high: number;
    low: number;
    price: number;
    trPre: number;
    trPost: number;
    /** Browser-only. An estimated close can drive price indicators without a complete OHLC or volume. */
    provisional?: 'price' | 'ohl';
    /** R71: shares traded, restated in today's shares (× later splits, like the price ÷ them). Absent or null = not
     *  stored; weekly and monthly points carry the period's sum. */
    volume?: number | null;
};

// ---- withholding rate (Profile setting) ----

export const DEFAULT_WITHHOLDING = 0.3;
export const MAX_WITHHOLDING = 0.3;
export const WITHHOLDING_STEP = 0.05;
export const WITHHOLDING_OPTIONS = [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3] as const;

/** 0% to 30% in 5% steps, or null. */
export function validWithholding(raw: unknown): number | null {
    const x = Number(raw);
    if (!Number.isFinite(x) || x < 0 || x > MAX_WITHHOLDING + 1e-9) return null;
    const steps = Math.round(x / WITHHOLDING_STEP);
    if (Math.abs(steps * WITHHOLDING_STEP - x) > 1e-9) return null;
    return Math.round(steps * WITHHOLDING_STEP * 100) / 100;
}

// ---- splits and total return ----

/** Prices and distributions restated in today's shares: each bar before a split is divided by the later splits. */
export function splitAdjusted(bars: readonly SeriesBar[]): SeriesBar[] {
    const out = new Array<SeriesBar>(bars.length);
    let factor = 1; // product of the split factors after bar i
    for (let i = bars.length - 1; i >= 0; i--) {
        const b = bars[i];
        out[i] = {
            ...b, open: b.open / factor, high: b.high / factor, low: b.low / factor, close: b.close / factor, divCash: b.divCash / factor,
            ...(typeof b.volume === 'number' ? { volume: b.volume * factor } : {}),
        };
        const f = b.splitFactor > 0 ? b.splitFactor : 1;
        factor *= f;
    }
    return out;
}

/**
 * The three lines over the whole history. A distribution on the first bar is not counted (buying at that close
 * misses it). Bars with no positive close are skipped. `kept`: the share actually kept per ex-date, from the ledger
 * (R47); an ex-date without one uses 1 − `withholding`.
 */
export function buildSeries(rawBars: readonly SeriesBar[], withholding: number, kept: Readonly<Record<string, number>> = {}): ChartPoint[] {
    const bars = splitAdjusted([...rawBars].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))).filter((b) => b.close > 0);
    const keep = 1 - Math.min(Math.max(withholding, 0), 1);
    const out: ChartPoint[] = [];
    let pre = 1;  // shares held by a $price_0 investment with everything reinvested
    let post = 1; // the same after withholding
    for (let i = 0; i < bars.length; i++) {
        const b = bars[i];
        if (i > 0 && b.divCash > 0) {
            pre *= 1 + b.divCash / b.close;
            post *= 1 + (b.divCash * (kept[b.date] ?? keep)) / b.close;
        }
        out.push({
            date: b.date, open: b.open || b.close, high: b.high || b.close, low: b.low || b.close, price: b.close, trPre: pre * b.close, trPost: post * b.close,
            ...(typeof b.volume === 'number' ? { volume: b.volume } : {}),
        });
    }
    return out;
}

/** The window from `from` on, with both total-return lines restarted at the window's first price. */
export function rebase(points: readonly ChartPoint[], from?: string | null): ChartPoint[] {
    const win = from ? points.filter((p) => p.date >= from) : [...points];
    if (!win.length) return [];
    const p0 = win[0].price;
    const kPre = p0 / win[0].trPre;
    const kPost = p0 / win[0].trPost;
    return win.map((p) => ({ ...p, trPre: p.trPre * kPre, trPost: p.trPost * kPost }));
}

// ---- daily, weekly, monthly ----

export type Interval = 'day' | 'week' | 'month';
export const weekKey = (date: string) => addDays(date, -((dayOfWeek(date) + 6) % 7));
const monthKey = (date: string) => date.slice(0, 7);

/**
 * One point per week or month: the period's last trading day (its own values; total return is already worked out
 * on the daily line). Open is the period's first open, high/low its extremes, for candles. Volume (R71) is the sum of
 * the period's days that have one; a period with none has none.
 */
export function resample(points: readonly ChartPoint[], interval: Interval): ChartPoint[] {
    if (interval === 'day') return [...points];
    const key = interval === 'week' ? weekKey : monthKey;
    const out: ChartPoint[] = [];
    let cur: ChartPoint | null = null;
    let curKey = '';
    for (const p of points) {
        const k = key(p.date);
        if (cur && k === curKey) {
            const volume = addVolume(cur.volume, p.volume);
            cur = { ...p, open: cur.open, high: Math.max(cur.high, p.high), low: Math.min(cur.low, p.low) };
            if (volume === undefined) delete cur.volume; else cur.volume = volume;
        } else {
            if (cur) out.push(cur);
            cur = { ...p };
            curKey = k;
        }
    }
    if (cur) out.push(cur);
    return out;
}

function addVolume(a: number | null | undefined, b: number | null | undefined): number | undefined {
    const x = typeof a === 'number' ? a : undefined;
    const y = typeof b === 'number' ? b : undefined;
    return x === undefined ? y : y === undefined ? x : x + y;
}

// ---- markers ----

export type DividendMarker = { date: string; amount: number; keep?: number }; // per share as paid then (not split-restated); keep: R47's k
export type SplitMarker = { date: string; ratio: number };

export const dividendMarkers = (bars: readonly SeriesBar[]): DividendMarker[] =>
    bars.filter((b) => b.divCash > 0).map((b) => ({ date: b.date, amount: b.divCash }));

export const splitMarkers = (bars: readonly SeriesBar[]): SplitMarker[] =>
    bars.filter((b) => b.splitFactor > 0 && Math.abs(b.splitFactor - 1) > 1e-9).map((b) => ({ date: b.date, ratio: b.splitFactor }));

// ---- the normal range ("normal volatility band") ----

export const BAND_SESSIONS = 20;
export const BAND_LOOKBACK = 252;
export const BAND_MIN_SESSIONS = 10;
export const BAND_Z = 1.645; // two-sided 90%

export type BandPoint = { date: string; upper: number; lower: number };
export type Band = { sigma: number; estimated: boolean; from: string; close: number; points: BandPoint[] };

const logReturns = (closes: readonly number[]) => {
    const out: number[] = [];
    for (let i = 1; i < closes.length; i++) if (closes[i - 1] > 0 && closes[i] > 0) out.push(Math.log(closes[i] / closes[i - 1]));
    return out;
};
export const stdev = (xs: readonly number[]) => {
    if (xs.length < 2) return 0;
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
};

/**
 * σ = standard deviation of the last 252 daily log returns of the split-adjusted close. From the last close, for the
 * next 20 trading days, close × exp(±1.645 σ √t). Under 252 returns, σ is estimated as k × the reference's σ (R5's
 * volatility ratio, passed in as `estimate`), and marked so; under 10 sessions there is no band.
 */
export function volatilityBand(
    rawBars: readonly SeriesBar[],
    opts: { estimate?: (adjusted: SeriesBar[]) => number | null; closed?: ReadonlySet<string> } = {},
): Band | null {
    const bars = splitAdjusted(rawBars).filter((b) => b.close > 0);
    if (bars.length < BAND_MIN_SESSIONS) return null;
    const last = bars[bars.length - 1];
    let sigma: number | null;
    let estimated = false;
    if (bars.length > BAND_LOOKBACK) {
        sigma = stdev(logReturns(bars.slice(-(BAND_LOOKBACK + 1)).map((b) => b.close)));
    } else {
        sigma = opts.estimate?.(bars) ?? null;
        estimated = true;
    }
    if (sigma === null || !Number.isFinite(sigma) || sigma <= 0) return null;
    const points: BandPoint[] = [];
    let d = last.date;
    for (let t = 1; t <= BAND_SESSIONS; t++) {
        d = nextTradingDay(addDays(d, 1), opts.closed);
        const w = BAND_Z * sigma * Math.sqrt(t);
        points.push({ date: d, upper: last.close * Math.exp(w), lower: last.close * Math.exp(-w) });
    }
    return { sigma, estimated, from: last.date, close: last.close, points };
}

// ---- withholding check against the ledger ----

export const CHECK_MONTHS = 12;
export const CHECK_MIN_PAYMENTS = 3;
export const CHECK_TOLERANCE = 0.02;

export type DistributionFlow = { date: string; amountCents: number; kind: 'distribution' | 'withholding' };

/**
 * Over the last 12 months: withheld ÷ paid, from the ledger. Returned only when at least 3 distributions were paid and
 * the share differs from the setting by more than 2 percentage points. A hint, never an automatic change.
 */
export function withholdingCheck(flows: readonly DistributionFlow[], setting: number, today: string): { actual: number; payments: number } | null {
    const since = addDays(today, -365);
    let paid = 0;
    let withheld = 0;
    let payments = 0;
    for (const f of flows) {
        if (f.date < since || f.date > today) continue;
        if (f.kind === 'distribution') { paid += f.amountCents; if (f.amountCents > 0) payments++; }
        else withheld += f.amountCents;
    }
    if (payments < CHECK_MIN_PAYMENTS || paid <= 0) return null;
    const actual = Math.max(0, -withheld) / paid;
    return Math.abs(actual - setting) > CHECK_TOLERANCE + 1e-9 ? { actual, payments } : null;
}
