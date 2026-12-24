'use server';

import { paletteResults, type StockSearchResult } from '@/lib/actions/finnhub.actions';

// The palette is the only Finnhub client action. The provider module stays server-only.
export async function searchStocksForPalette(query: string): Promise<StockSearchResult> {
    return paletteResults(query);
}
