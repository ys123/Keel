'use server';

import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { isRateLimited } from '@/lib/rate-limit';
import { loadFundamentals } from '@/lib/fundamentals/store';
import type { FundamentalsResult } from '@/lib/fundamentals/series';

// R76: the fundamentals layers' data for one stock, over /api/background (never a server action from the page). Asked
// when the user ticks a fundamentals layer or picks another symbol with one ticked, and when the watch chart opens with
// one ticked but nothing stored yet. Alpha Vantage is asked at most once a week per symbol (lib/fundamentals/store.ts).
export async function getFundamentalSeries(symbol: string): Promise<FundamentalsResult> {
    const userId = await requireUserIdForRead();
    if (typeof symbol !== 'string') return { ok: false, reason: 'no-data' };
    if (await isRateLimited(`fundamental-series:${userId}`, 60, 600)) return { ok: false, reason: 'quota' };
    return loadFundamentals(symbol);
}
