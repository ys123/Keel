import 'server-only';
// The reference price for an order (the last complete session's close, Schwab's "At Close") and the limit markup
// from the last MARKUP_WINDOW opening gaps (R55, lib/order-calc.ts), from Tiingo daily bars only (lib/market/daily-bars.ts). No bars, no reference: the
// order card then asks for the close by hand. Bars more than one session old are returned but marked stale, and the
// card shows "market data out of date" instead of a limit.

import { productCents } from '@/lib/ledger/money';
import { daysAgo, getDailyBarsResult, type DailyBar } from '@/lib/market/daily-bars';
import { sessionClose } from '@/lib/chart/intraday';
import { assessFreshness, type Freshness } from '@/lib/market/freshness';
import { gapsFromBars, markupFromGaps, markupWindowOn, MARKUP_HISTORY_DAYS } from '@/lib/order-calc';
import { nowInNewYork } from '@/lib/nyse-calendar';

export type Reference = {
    symbol: string;
    date: string;
    closeCents: number;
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

export function referenceFromBars(symbol: string, bars: readonly (Pick<DailyBar, 'date' | 'open' | 'close'> & Partial<Pick<DailyBar, 'splitFactor'>>)[], freshness: Freshness, now = new Date()): Reference | null {
    const i = lastCompleteIndex(bars, now);
    if (i < 0) return null;
    const window = markupWindowOn(nowInNewYork(now).date);
    const gaps = gapsFromBars(bars, i, window);
    return { symbol, date: bars[i].date, closeCents: productCents(1, bars[i].close), markup: markupFromGaps(gaps), gaps: gaps.length, window, source: 'tiingo', freshness: freshness.lastDate === bars[i].date ? freshness : assessFreshness(bars[i].date, now) };
}

// Enough bars for MARKUP_WINDOW gaps plus the previous close, with room for holidays.
export async function getReference(symbol: string): Promise<Reference | null> {
    const daily = await getDailyBarsResult(symbol, daysAgo(MARKUP_HISTORY_DAYS));
    return daily && daily.bars.length ? referenceFromBars(symbol, daily.bars, daily.freshness) : null;
}
