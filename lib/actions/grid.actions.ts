'use server';

import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { isRateLimited } from '@/lib/rate-limit';
import { parseGridQuery, readGridPage, type GridPage } from '@/lib/market/grid';

/** R73: one page of the watch page's grid (through /api/background, never as an automatic server action). The query
 *  is checked here; the source is the signed-in user's own (their holdings, watchlists) or market data. */
export async function getGridPage(query: unknown): Promise<GridPage | null> {
    const userId = await requireUserIdForRead();
    if (await isRateLimited(`grid-page:user:${userId}`, 1200, 3600)) return null;
    return readGridPage(userId, parseGridQuery(query));
}
