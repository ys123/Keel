'use server';

import { requireUserId } from '@/lib/better-auth/auth';
import { isRateLimited } from '@/lib/rate-limit';
import { writeWatchLayout } from '@/lib/chart/watch-layout-store';

/** R68: the watch page's state, saved 500 ms after the last change (through /api/background, not a server action).
 *  The server checks the shape and the 8 KB cap (lib/chart/watch-layout.ts). */
export async function saveWatchLayout(layout: unknown): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    if (await isRateLimited(`watch-layout:user:${userId}`, 600, 3600)) return { ok: false };
    return { ok: await writeWatchLayout(userId, layout) };
}
