'use server';

import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { userPrefModel } from '@/database/models/user-pref.model';
import { requireUserId, requireUserIdForRead } from '@/lib/better-auth/auth';
import { isTimeZone } from '@/lib/display-time';
import { defaultTimeZone } from '@/lib/display-time.server';

/** Profile → 偏好 → 显示时区: the saved zone ('' = none) and the instance default used without one. */
export async function getDisplayTimeZoneSetting(): Promise<{ saved: string; fallback: string }> {
    const fallback = defaultTimeZone();
    try {
        const userId = await requireUserIdForRead();
        const db = await connectToDatabase();
        const saved = (await userPrefModel(db).findOne({ userId }, { displayTimeZone: 1 }).lean())?.displayTimeZone;
        return { saved: isTimeZone(saved) ? saved : '', fallback };
    } catch {
        return { saved: '', fallback };
    }
}

/** Saves the zone every time on screen is shown in; '' goes back to the instance default. Logged as a rule change. */
export async function setDisplayTimeZone(tz: string): Promise<{ ok: boolean; error?: 'invalid' }> {
    const userId = await requireUserId();
    const value = String(tz ?? '').trim();
    if (value && !isTimeZone(value)) return { ok: false, error: 'invalid' };
    const db = await connectToDatabase();
    await userPrefModel(db).updateOne({ userId }, value ? { $set: { displayTimeZone: value } } : { $unset: { displayTimeZone: 1 } }, { upsert: true });
    await behaviorEventModel(db).create({ userId, type: 'rule_change', at: new Date(), data: { setting: 'displayTimeZone', value: value || null } });
    revalidatePath('/', 'layout');
    return { ok: true };
}
