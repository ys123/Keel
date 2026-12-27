// Entry audit (T6): were my buy points worse than buying on a random day of the same week?
//
// For each buy fill, the worst dip over the next 5 and 21 sessions, measured from the fill price:
//     mae_h = lowest low of the next h sessions / fill price - 1
// and the same measure for buying at the close on each trading day of that ISO week, averaged: what a random day of
// the week would have given. diff = mine - random; negative means my entry was worse (a deeper dip afterwards).
// Fills with fewer than 21 sessions after them (for every day of their week) are not counted yet.
//
// The verdict uses the 21-session diff: under 26 fills there is no verdict; with 26 or more, t <= -2 means
// "systematically worse than random", anything else "no significant difference". Descriptive only, no timing advice.

import { addDays, dayOfWeek } from '@/lib/nyse-calendar';

export type AuditFill = { date: string; symbol: string; price: number; qty: number };
export type AuditBar = { date: string; close: number; low: number; splitFactor?: number };

export const MIN_FILLS = 26;
export const T_WORSE = -2;
export const HORIZONS = [5, 21] as const;

export type AuditedFill = {
    date: string;
    symbol: string;
    price: number;
    mine: { 5: number; 21: number };
    random: { 5: number; 21: number };
    diff: { 5: number; 21: number };
};

export type Stat = { mean: number; t: number | null };
export type EntryAudit = {
    n: number;            // fills evaluated
    pending: number;      // buy fills too recent (or without bars) to evaluate yet
    diff5: Stat | null;
    diff21: Stat | null;
    verdict: 'insufficient' | 'worse' | 'noDifference';
    fills: AuditedFill[];
};

// Monday of the ISO week holding `date`
export const isoWeekStart = (date: string) => addDays(date, -((dayOfWeek(date) + 6) % 7));

/** Worst dip over the h sessions after bar i, from `entry`: lowest low / entry - 1; null without h sessions after. */
export function maeAt(bars: AuditBar[], i: number, h: number, entry: number): number | null {
    if (i < 0 || h <= 0 || i + h >= bars.length || !(entry > 0)) return null;
    let mn = Infinity, units = 1;
    for (let j = i + 1; j <= i + h; j++) {
        // All later lows must be comparable to one share on the entry date.
        units *= bars[j].splitFactor ?? 1;
        const low = bars[j].low * units;
        if (!(low > 0) || !Number.isFinite(low)) return null;
        mn = Math.min(mn, low);
    }
    return mn / entry - 1;
}

export function stat(xs: number[]): Stat | null {
    if (!xs.length) return null;
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    if (xs.length < 2) return { mean, t: null };
    const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length - 1));
    return { mean, t: Number.isFinite(sd) && sd > Number.EPSILON * Math.max(1, Math.abs(mean)) ? mean / (sd / Math.sqrt(xs.length)) : null };
}

/** `barsBySymbol`: daily bars per symbol, oldest first. Sells and zero-quantity rows are ignored. */
export function auditEntries(fills: AuditFill[], barsBySymbol: Record<string, AuditBar[]>): EntryAudit {
    const buys = fills.filter((f) => f.qty > 0 && f.price > 0);
    const audited: AuditedFill[] = [];
    for (const f of buys) {
        const bars = barsBySymbol[f.symbol];
        if (!bars?.length) continue;
        const i = bars.findIndex((b) => b.date >= f.date);
        if (i < 0 || bars[i].date !== f.date) continue; // no bar for the fill's session
        const week = isoWeekStart(f.date);
        const days: number[] = [];
        for (let j = i; j >= 0 && isoWeekStart(bars[j].date) === week; j--) days.unshift(j);
        for (let j = i + 1; j < bars.length && isoWeekStart(bars[j].date) === week; j++) days.push(j);

        const mine = { 5: maeAt(bars, i, 5, f.price), 21: maeAt(bars, i, 21, f.price) };
        const avg = (h: number) => {
            const xs = days.map((j) => maeAt(bars, j, h, bars[j].close));
            return xs.some((x) => x === null) ? null : (xs as number[]).reduce((s, x) => s + x, 0) / xs.length;
        };
        const random = { 5: avg(5), 21: avg(21) };
        if (mine[5] === null || mine[21] === null || random[5] === null || random[21] === null) continue;
        audited.push({
            date: f.date, symbol: f.symbol, price: f.price,
            mine: { 5: mine[5], 21: mine[21] },
            random: { 5: random[5], 21: random[21] },
            diff: { 5: mine[5] - random[5], 21: mine[21] - random[21] },
        });
    }
    const diff5 = stat(audited.map((a) => a.diff[5]));
    const diff21 = stat(audited.map((a) => a.diff[21]));
    const n = audited.length;
    const verdict = n < MIN_FILLS ? 'insufficient' : diff21?.t != null && diff21.t <= T_WORSE ? 'worse' : 'noDifference';
    return { n, pending: buys.length - n, diff5, diff21, verdict, fills: audited };
}
