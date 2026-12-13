'use server';

// R66: extra closed days (a temporary NYSE closure) are a setting, so they are changed only in Profile → plan
// (#market-closures). They stay where they always were, order_settings.closed, and every place that works out buy
// dates keeps reading that one copy through readPlanSchedule (R15).

import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { orderSettingsModel } from '@/database/models/order-settings.model';
import { requireUserId, requireUserIdForRead } from '@/lib/better-auth/auth';
import { readOrderSettings } from '@/lib/order-settings-store';
import { sanitizeOrderSettings } from '@/lib/order-settings';
import { isRateLimited } from '@/lib/rate-limit';

export async function getMarketClosures(): Promise<string[]> {
    try {
        return (await readOrderSettings(await requireUserIdForRead())).closed;
    } catch {
        return [];
    }
}

export async function saveMarketClosures(dates: unknown): Promise<{ ok: true; closed: string[] } | { ok: false; error: 'rateLimited' }> {
    const userId = await requireUserId();
    if (await isRateLimited(`market-closures:${userId}`, 30, 60)) return { ok: false, error: 'rateLimited' };
    // Same cleaning as before: YYYY-MM-DD strings, no duplicates, sorted, the most recent 200
    const closed = sanitizeOrderSettings({ closed: Array.isArray(dates) ? dates : [] }).closed;
    const db = await connectToDatabase();
    await orderSettingsModel(db).updateOne({ userId }, { $set: { 'settings.closed': closed } }, { upsert: true });
    revalidatePath('/', 'layout');
    return { ok: true, closed };
}
