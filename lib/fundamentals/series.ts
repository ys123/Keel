// R76: a stock's quarterly fundamentals on the watch chart: P/E TTM, shares outstanding, revenue TTM (from Alpha
// Vantage, stored weekly in `fundamental_series`) and dividends per share TTM (from the Tiingo bars already on the
// page). Pure functions: the browser draws them, the server parses and stores them.
//
// No future data (B289): every quarterly number carries the first date it was public (`date`). A day's value uses only
// the numbers public on or before that day. EARNINGS gives each quarter's report date and time: a report after the
// close (or at an unknown time) counts from the next day, since that day's close came before it; before the open,
// from the same day. Revenue and shares come from INCOME_STATEMENT and BALANCE_SHEET, which have no report date:
// they take the EARNINGS report date of the same fiscal quarter, else the quarter end + 90 days (later than the SEC's
// 10-Q / 10-K deadlines, so never early).
//
// Splits: Alpha Vantage restates EPS and shares outstanding to today's shares (checked 2026-12-16 on AAPL around the
// 2014 7:1 and 2020 4:1 splits: 2020-06-30 EPS 0.65, shares 17.4 B), the same basis as the chart's split-adjusted
// price, so nothing is restated here. The weekly refetch picks up a new split's restatement.

import { splitFactorAfter } from '@/lib/chart/indicators';
import type { DividendMarker, SplitMarker } from '@/lib/chart/series';

/** One quarter: its fiscal end, the first date it was public, the value. */
export type FundPoint = { period: string; date: string; value: number };
export type FundamentalSeries = {
    symbol: string;
    /** Quarterly reported EPS. */
    eps: FundPoint[];
    /** Quarterly total revenue (USD). */
    revenue: FundPoint[];
    /** Common shares outstanding at the quarter end. */
    shares: FundPoint[];
    /** When it was asked of Alpha Vantage (ISO). */
    fetchedAt: string;
};
/** What a layer gets for the shown symbol: the series, or why there is none. */
export type FundamentalsResult =
    | { ok: true; series: FundamentalSeries }
    | { ok: false; reason: 'fund' | 'no-key' | 'no-data' | 'quota' | 'failed' };

/** The stored copy a page view hands to the watch chart; `due`: over a week old, so the browser asks for a fresh one. */
export type StoredFundamentals = { symbol: string; result: FundamentalsResult; due: boolean };

/** How long a stored series is used before Alpha Vantage is asked again (B290). */
export const FUNDAMENTALS_TTL_MS = 7 * 24 * 3600_000;
/** How long after a quarter's end revenue and shares count as public when EARNINGS has no date for it. */
export const FALLBACK_PUBLIC_DAYS = 90;
/** The four quarters of a TTM sum must span at most this many days between the first and last quarter end. */
const TTM_SPAN_DAYS = 300;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const num = (v: unknown): number | null => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v !== 'string' || v.trim() === '' || v === 'None') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

export function addDays(date: string, days: number): string {
    return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
const daysBetween = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

const byPeriod = (a: FundPoint, b: FundPoint) => (a.period < b.period ? -1 : a.period > b.period ? 1 : 0);
function uniq(rows: FundPoint[]): FundPoint[] {
    const m = new Map<string, FundPoint>();
    for (const r of rows) m.set(r.period, r);
    return [...m.values()].sort(byPeriod);
}

/** EARNINGS quarterlyEarnings → EPS by quarter, each public from its report day (after the close: the next day). */
export function parseEarnings(body: unknown): FundPoint[] {
    const rows = (body as { quarterlyEarnings?: unknown })?.quarterlyEarnings;
    if (!Array.isArray(rows)) return [];
    const out: FundPoint[] = [];
    for (const r of rows as Record<string, unknown>[]) {
        const period = r?.fiscalDateEnding;
        const reported = r?.reportedDate;
        const value = num(r?.reportedEPS);
        if (typeof period !== 'string' || !ISO.test(period) || typeof reported !== 'string' || !ISO.test(reported) || value === null) continue;
        out.push({ period, date: r.reportTime === 'pre-market' ? reported : addDays(reported, 1), value });
    }
    return uniq(out);
}

/** INCOME_STATEMENT / BALANCE_SHEET quarterlyReports → one field by quarter, public from the EARNINGS date of the same
 *  quarter (a few days' difference in the quarter end is the same quarter), else the quarter end + 90 days. */
export function parseQuarterly(body: unknown, field: string, eps: readonly FundPoint[]): FundPoint[] {
    const rows = (body as { quarterlyReports?: unknown })?.quarterlyReports;
    if (!Array.isArray(rows)) return [];
    const out: FundPoint[] = [];
    for (const r of rows as Record<string, unknown>[]) {
        const period = r?.fiscalDateEnding;
        const value = num(r?.[field]);
        if (typeof period !== 'string' || !ISO.test(period) || value === null || value <= 0) continue;
        const same = eps.find((e) => Math.abs(daysBetween(e.period, period)) <= 10);
        out.push({ period, date: same ? same.date : addDays(period, FALLBACK_PUBLIC_DAYS), value });
    }
    return uniq(out);
}

/** The three Alpha Vantage answers → the stored series. Null when nothing usable came back. */
export function buildFundamentals(symbol: string, bodies: { earnings: unknown; income: unknown; balance: unknown }, fetchedAt: string): FundamentalSeries | null {
    const eps = parseEarnings(bodies.earnings);
    const revenue = parseQuarterly(bodies.income, 'totalRevenue', eps);
    const shares = parseQuarterly(bodies.balance, 'commonStockSharesOutstanding', eps);
    if (!eps.length && !revenue.length && !shares.length) return null;
    return { symbol: symbol.toUpperCase(), eps, revenue, shares, fetchedAt };
}

// ---- on the chart's days ----

/** For each day, the quarters public by then (by period, oldest first): a pointer that only moves forward. */
function walk<T>(dates: readonly string[], rows: readonly FundPoint[], at: (known: FundPoint[]) => T): T[] {
    const byDate = [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : byPeriod(a, b)));
    const known: FundPoint[] = [];
    let j = 0;
    let cached: T | undefined;
    let dirty = true;
    return dates.map((d) => {
        while (j < byDate.length && byDate[j].date <= d) {
            const r = byDate[j++];
            // keep it sorted by period (a late restatement can land after a newer quarter)
            let k = known.length;
            while (k > 0 && known[k - 1].period > r.period) k--;
            if (k > 0 && known[k - 1].period === r.period) known[k - 1] = r;
            else known.splice(k, 0, r);
            dirty = true;
        }
        if (dirty) { cached = at(known); dirty = false; }
        return cached as T;
    });
}

/** Sum of the last four public quarters, when they are four consecutive quarters; NaN otherwise. */
function ttm(known: readonly FundPoint[]): number {
    if (known.length < 4) return NaN;
    const last = known.slice(-4);
    if (daysBetween(last[0].period, last[3].period) > TTM_SPAN_DAYS) return NaN;
    return last.reduce((s, r) => s + r.value, 0);
}

/** TTM EPS public on each day. */
export const epsTtmArr = (dates: readonly string[], eps: readonly FundPoint[]) => walk(dates, eps, ttm);

/** P/E TTM: the day's close ÷ the sum of the last four quarters' EPS public by that day. EPS ≤ 0: no point (NaN). */
export function peTtmArr(points: readonly { date: string; price: number }[], eps: readonly FundPoint[]): number[] {
    const e = epsTtmArr(points.map((p) => p.date), eps);
    return points.map((p, i) => (e[i] > 0 && p.price > 0 ? p.price / e[i] : NaN));
}

/** Revenue TTM public on each day. */
export const revenueTtmArr = (dates: readonly string[], revenue: readonly FundPoint[]) => walk(dates, revenue, ttm);

/** The latest shares outstanding public on each day. */
export const sharesArr = (dates: readonly string[], shares: readonly FundPoint[]) => walk(dates, shares, (k) => (k.length ? k[k.length - 1].value : NaN));

/** Dividends per share over the last 365 days (ex-dates on or before the day), in today's shares, before tax. NaN until
 *  a full year of history is behind the day. */
export function dpsTtmArr(points: readonly { date: string }[], dividends: readonly DividendMarker[], splits: readonly SplitMarker[]): number[] {
    const divs = dividends.filter((d) => d.amount > 0).map((d) => ({ date: d.date, cash: d.amount / splitFactorAfter(splits, d.date) })).sort((a, b) => (a.date < b.date ? -1 : 1));
    if (!points.length) return [];
    const first = points[0].date;
    let lo = 0;
    let hi = 0;
    let sum = 0;
    return points.map((p) => {
        const from = addDays(p.date, -365);
        while (hi < divs.length && divs[hi].date <= p.date) sum += divs[hi++].cash;
        while (lo < hi && divs[lo].date <= from) sum -= divs[lo++].cash;
        if (from < first) return NaN;
        return Math.max(0, sum);
    });
}

/** Whether a stored series is still fresh at `now` (B290: one request round per symbol per week). */
export const isFresh = (fetchedAt: Date | string | null | undefined, now = Date.now()) =>
    !!fetchedAt && now - new Date(fetchedAt).getTime() < FUNDAMENTALS_TTL_MS;
