import 'server-only';

import { getLiveQuotes } from '@/lib/actions/finnhub.actions';
import { daysAgo, getDailyBarsResult } from '@/lib/market/daily-bars';
import { assessFreshness } from '@/lib/market/freshness';
import { lastCompleteIndex } from '@/lib/market/reference';

// Holdings are valued at the last complete session's close (Tiingo, from the stored bars): the main numbers on
// /ledger and the Overview don't move with every tick. Finnhub's live quote rides along as an intraday reference
// only, shown in small type.
export type LedgerPrices = {
    prices: Record<string, number | null>;   // close used for valuation
    asOf: Record<string, string>;            // that close's date
    intraday: Record<string, number | null>; // Finnhub live quote, reference only
    stale: string[];                         // symbols whose close is more than one session old
};

export async function getLedgerPrices(symbols: string[]): Promise<LedgerPrices> {
    if (!symbols.length) return { prices: {}, asOf: {}, intraday: {}, stale: [] };
    const [quotes, closes] = await Promise.all([
        getLiveQuotes(symbols).catch(() => ({} as Record<string, { c?: number }>)),
        Promise.all(symbols.map(async (s) => {
            const daily = await getDailyBarsResult(s, daysAgo(20));
            const i = daily ? lastCompleteIndex(daily.bars) : -1;
            return [s, i >= 0 ? daily!.bars[i] : null, i < 0 || (daily!.freshness.lastDate === daily!.bars[i].date ? daily!.freshness.stale : assessFreshness(daily!.bars[i].date).stale)] as const;
        })),
    ]);
    const prices: Record<string, number | null> = {};
    const asOf: Record<string, string> = {};
    const intraday: Record<string, number | null> = {};
    const stale: string[] = [];
    for (const [s, bar, isStale] of closes) {
        prices[s] = bar?.close ?? null;
        if (bar) asOf[s] = bar.date;
        if (bar && isStale) stale.push(s);
        const live = quotes[s]?.c;
        intraday[s] = typeof live === 'number' && live > 0 ? live : null;
    }
    return { prices, asOf, intraday, stale: stale.sort() };
}
