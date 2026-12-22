import 'server-only';
import { cache } from 'react';
import { connectToDatabase } from '@/database/mongoose';
import { userPrefModel } from '@/database/models/user-pref.model';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { FALLBACK_TIME_ZONE, isTimeZone } from '@/lib/display-time';

/** The instance default: DISPLAY_TIMEZONE in .env when it is a valid zone, else UTC. */
export function defaultTimeZone(): string {
    const env = process.env.DISPLAY_TIMEZONE?.trim();
    return isTimeZone(env) ? env : FALLBACK_TIME_ZONE;
}

/** The signed-in user's display time zone (Profile → 偏好), else the instance default. Once per request. */
export const readDisplayTimeZone = cache(async (): Promise<string> => {
    try {
        const userId = await requireUserIdForRead();
        const db = await connectToDatabase();
        const saved = (await userPrefModel(db).findOne({ userId }, { displayTimeZone: 1 }).lean())?.displayTimeZone;
        if (isTimeZone(saved)) return saved;
    } catch { /* not signed in, outside a request, or no database: the default */ }
    return '';
});

export async function getDisplayTimeZone(): Promise<string> {
    return (await readDisplayTimeZone()) || defaultTimeZone();
}
