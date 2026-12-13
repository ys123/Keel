'use server';

// R62: Profile → data sources → stored daily bars, a page at a time (search, filter, previous / next). Reads only:
// the user's own symbols (lib/market/stored-symbols.ts), the open page's newest bars, never a key.

import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { isRateLimited } from '@/lib/rate-limit';
import { listStoredSymbolsFor, type StoredSymbolsPage } from '@/lib/market/stored-symbols';

export type ListStoredSymbolsResult = { ok: true; page: StoredSymbolsPage } | { ok: false; error: 'unauthorized' | 'rate-limited' };

export async function listStoredSymbols(input: { q?: string; filter?: string; page?: number }): Promise<ListStoredSymbolsResult> {
    let userId: string;
    try {
        userId = await requireUserIdForRead();
    } catch {
        return { ok: false, error: 'unauthorized' };
    }
    // Typing in the search box sends one request per pause; 120 a minute is far more than a person needs
    if (await isRateLimited(`stored-symbols:user:${userId}`, 120, 60)) return { ok: false, error: 'rate-limited' };
    const { page } = await listStoredSymbolsFor(userId, {
        q: typeof input?.q === 'string' ? input.q : '',
        filter: typeof input?.filter === 'string' ? input.filter : 'all',
        page: typeof input?.page === 'number' ? input.page : 1,
    });
    return { ok: true, page };
}
