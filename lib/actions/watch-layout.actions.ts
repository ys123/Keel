'use server';

import { requireUserId } from '@/lib/better-auth/auth';
import { isRateLimited } from '@/lib/rate-limit';
import { removeWatchTemplate, writeWatchLayout, writeWatchTemplate, type TemplateWrite } from '@/lib/chart/watch-layout-store';
import type { WatchTemplate } from '@/lib/chart/watch-tools';

/** R68: the watch page's state, saved 500 ms after the last change (through /api/background, not a server action).
 *  The server checks the shape and the 8 KB cap (lib/chart/watch-layout.ts). */
export async function saveWatchLayout(layout: unknown): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    if (await isRateLimited(`watch-layout:user:${userId}`, 600, 3600)) return { ok: false };
    return { ok: await writeWatchLayout(userId, layout) };
}

/** R79: save a chart template (a click on "save as template"). */
export async function saveWatchTemplate(template: unknown): Promise<TemplateWrite> {
    const userId = await requireUserId();
    if (await isRateLimited(`watch-template:user:${userId}`, 120, 3600)) return { ok: false, reason: 'invalid' };
    return writeWatchTemplate(userId, template);
}

export async function deleteWatchTemplate(name: string): Promise<WatchTemplate[]> {
    const userId = await requireUserId();
    if (await isRateLimited(`watch-template:user:${userId}`, 120, 3600)) return [];
    return removeWatchTemplate(userId, name);
}
