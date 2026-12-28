import 'server-only';
// The reference price for an order (the last complete session's close, Schwab's "At Close") and the limit markup
// from the last MARKUP_WINDOW opening gaps (R55, lib/order-calc.ts), from Tiingo daily bars only (lib/market/daily-bars.ts). No bars, no reference: the
// order card then asks for the close by hand. Bars more than one session old are returned but marked stale, and the
// card shows "market data out of date" instead of a limit.

import { productCents } from '@/lib/ledger/money';
import { daysAgo, getDailyBarsResult, type DailyBar } from '@/lib/market/daily-bars';
import { sessionClose } from '@/lib/chart/intraday';
import { assessFreshness, type Freshness } from '@/lib/market/freshness';
import { sessionReference, type SessionAdjustment, gapsFromBars, markupFromGaps, markupWindowOn, MARKUP_HISTORY_DAYS } from '@/lib/order-calc';
import { watchAdjustment } from '@/lib/market/tiingo';
import { isTradingDay, nowInNewYork } from '@/lib/nyse-calendar';

export type Reference = {
    symbol: string;
    date: string;
    closeCents: number;
    adjustment?: SessionAdjustment;
    adjustmentUnknown?: boolean;
    markup: number;
    gaps: number;
    /** The look-back window in force (R55): the markup used `gaps` of at most `window` opening gaps */
    window: number;
    source: 'tiingo';
    freshness: Freshness;
};

// Today's bar is still forming until the close (16:00 New York, plus a few minutes for the final print).
export function lastCompleteIndex(bars: readonly Pick<DailyBar, 'date'>[], now = new Date()): number {
    const ny = nowInNewYork(now);
    let i = bars.length - 1;
    while (i >= 0 && (bars[i].date > ny.date || (bars[i].date === ny.date && ny.minutes < sessionClose(ny.date) + 5))) i--;
    return i;
}

export async function orderAdjustment(symbol: string, last: string | undefined, now = new Date()) {
    const { date } = nowInNewYork(now);
    if (!last || date <= last || !isTradingDay(date)) return undefined;
    try { return await watchAdjustment(symbol, date, 300_000); } catch { return undefined; }
}

export function referenceFromBars(symbol: string, bars: readonly (Pick<DailyBar, 'date' | 'open' | 'close'> & Partial<Pick<DailyBar, 'splitFactor' | 'divCash'>>)[], freshness: Freshness, now = new Date(), action?: SessionAdjustment): Reference | null {
    const i = lastCompleteIndex(bars, now);
    if (i < 0) return null;
    const window = markupWindowOn(nowInNewYork(now).date);
    const gaps = gapsFromBars(bars, i, window);
    const day = nowInNewYork(now).date;
    const pending = day > bars[i].date && isTradingDay(day);
    const a = pending && action?.day === day ? action : undefined;
    const price = sessionReference(bars[i].close, a?.split, a?.dividend);
    if (!price) return null;
    return { symbol, date: bars[i].date, closeCents: productCents(1, price),
        ...(a && (a.split !== 1 || a.dividend > 0) && { adjustment: a }), ...(pending && !a && { adjustmentUnknown: true }), markup: markupFromGaps(gaps), gaps: gaps.length, window, source: 'tiingo', freshness: freshness.lastDate === bars[i].date ? freshness : assessFreshness(bars[i].date, now) };
}

// Enough bars for MARKUP_WINDOW gaps plus the previous close, with room for holidays.
export async function getReference(symbol: string): Promise<Reference | null> {
    const daily = await getDailyBarsResult(symbol, daysAgo(MARKUP_HISTORY_DAYS));
    if (!daily?.bars.length) return null;
    const now = new Date();
    return referenceFromBars(symbol, daily.bars, daily.freshness, now,
        await orderAdjustment(symbol, daily.bars[lastCompleteIndex(daily.bars, now)]?.date, now));
}
