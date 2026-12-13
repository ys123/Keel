import 'server-only';
// R65: watchlist rows straight from the database, so switching lists never waits on Finnhub. Name = what was stored
// when the symbol was added; price = the newest stored Tiingo close (a stored symbol), else none. The browser then fills
// in quotes, logos and market caps from /api/watchlist/rows (Finnhub's shared cache) and the Tiingo stream.

import { getStoredLatest } from '@/lib/market/daily-bars';

export type WatchlistRow = {
    symbol: string;
    name: string;
    price: number;
    change: number;
    changePercent: number;
    /** Quote time in seconds; 0 = the price is a stored close, not a quote */
    quoteTime: number;
    /** Date of the stored close the price came from (before a quote arrives) */
    closeDate?: string;
    currency: string;
    logo?: string;
    marketCap?: number;
};

export async function getStoredWatchlistRows(items: { symbol: string; company?: string }[]): Promise<WatchlistRow[]> {
    const latest = await getStoredLatest(items.map((i) => i.symbol.toUpperCase()), { count: false }).catch(() => ({} as Awaited<ReturnType<typeof getStoredLatest>>));
    return items.map(({ symbol, company }) => {
        const l = latest[symbol.toUpperCase()];
        return {
            symbol,
            name: company?.trim() || symbol,
            price: l?.close ?? 0,
            change: 0,
            changePercent: 0,
            quoteTime: 0,
            ...(l ? { closeDate: l.date } : {}),
            currency: 'USD',
        };
    });
}
