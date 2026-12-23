// R30: the one-day view of the watch chart. Five-minute bars from Tiingo's IEX endpoint
// (GET /iex/{ticker}/prices?startDate=<New York today>&resampleFreq=5min&columns=open,high,low,close), regular
// hours only (09:30 to 16:00 New York), with the live price from the existing stream folded into the last bar.
// IEX is one exchange: its prices are close to the whole market's, its volume is a small slice, so no volume is shown.
// Pure: no fetch and no clock of its own.

import { addDays, holidayOn, isTradingDay, nowInNewYork } from '@/lib/nyse-calendar';
import type { ChartSpec } from '@/lib/chart/spec';

export const BAR_MINUTES = 5;
export const OPEN_MINUTES = 9 * 60 + 30;
export const CLOSE_MINUTES = 16 * 60;

/** Scheduled shortened US equity sessions. Always check trading day first. */
export function sessionClose(day: string): number {
    const md = day.slice(5);
    return md === '12-24' || md === '07-03' || holidayOn(addDays(day, -1)) === 'thanksgiving' ? 13 * 60 : CLOSE_MINUTES;
}

/** time: New York wall clock, "YYYY-MM-DDTHH:mm", the bar's start */
export type IntradayBar = { incomplete?: boolean; time: string; open: number; high: number; low: number; close: number };

const pad = (n: number) => String(n).padStart(2, '0');
const label = (date: string, minutes: number) => `${date}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** The session the one-day view shows: today in New York once it has opened, else the last trading day before. */
export function sessionDay(now: Date): string {
    const ny = nowInNewYork(now);
    let day = ny.date;
    if (!isTradingDay(day) || ny.minutes < OPEN_MINUTES) {
        day = addDays(day, -1);
        while (!isTradingDay(day)) day = addDays(day, -1);
    }
    return day;
}

/** The five-minute bar a moment falls in, on New York's clock; null outside regular hours or on another day. */
export function barOf(at: Date, day: string): string | null {
    const ny = nowInNewYork(at);
    if (ny.date !== day || ny.minutes < OPEN_MINUTES || ny.minutes >= sessionClose(day) || !isTradingDay(day)) return null;
    return label(day, ny.minutes - (ny.minutes % BAR_MINUTES));
}

/** Tiingo's rows (UTC timestamps in `date`) as bars of New York day `day`, regular hours only, oldest first. */
export function intradayFromIex(json: unknown, day: string): IntradayBar[] {
    if (!Array.isArray(json)) return [];
    const out = new Map<string, IntradayBar>();
    for (const row of json as { date?: string; open?: number; high?: number; low?: number; close?: number }[]) {
        const t = Date.parse(row?.date ?? '');
        if (!Number.isFinite(t) || !positive(row.close)) continue;
        const time = barOf(new Date(t), day);
        if (!time) continue;
        const close = row.close;
        out.set(time, {
            time,
            ...(!positive(row.open) || !positive(row.high) || !positive(row.low) ? { incomplete: true } : {}),
            open: positive(row.open) ? row.open : close,
            high: positive(row.high) ? row.high : close,
            low: positive(row.low) ? row.low : close,
            close,
        });
    }
    return [...out.values()].sort((a, b) => (a.time < b.time ? -1 : 1));
}

/**
 * A live price folded into the bars: inside the last bar's five minutes it moves that bar's close (and its high or
 * low); in a later five minutes of the same session it opens one new bar; an older tick or one outside regular
 * hours changes nothing. Returns the same array when nothing changed.
 */
export function mergeLive(bars: readonly IntradayBar[], price: number, at: Date, day: string): readonly IntradayBar[] {
    if (!positive(price)) return bars;
    const time = barOf(at, day);
    if (!time) return bars;
    const last = bars[bars.length - 1];
    if (last && time < last.time) return bars;
    if (last && time === last.time) {
        if (last.close === price && last.high >= price && last.low <= price) return bars;
        return [...bars.slice(0, -1), { ...last, close: price, high: Math.max(last.high, price), low: Math.min(last.low, price) }];
    }
    // The first tick we saw need not be the bucket's open, high or low. Wait for the bar before displaying those.
    return [...bars, { time, open: price, high: price, low: price, close: price, incomplete: true }];
}

/** The one-day chart: the price through the day as one neutral line, yesterday's close as a dotted line. No volume,
 *  no candles (their up/down colours would be the colour emphasis this view leaves out). */
export function intradaySpec(bars: readonly IntradayBar[], prevClose: number | null, labels: { price: string; prevClose: string }): ChartSpec {
    return {
        interval: 'day',
        logScale: false,
        percent: false,
        lines: [{ id: 'price', kind: 'price', label: labels.price, main: true, data: bars.map((b) => ({ time: b.time, value: b.close })) }],
        candles: null,
        markers: [],
        priceLines: prevClose && prevClose > 0 ? [{ kind: 'prevClose', price: prevClose, label: labels.prevClose }] : [],
        band: null,
    };
}
