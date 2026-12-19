'use server';

import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { requireUserId } from '@/lib/better-auth/auth';
import { userPrefModel } from '@/database/models/user-pref.model';
import { connectToDatabase } from '@/database/mongoose';
import { ranges, type Period } from '@/lib/overview/holding';

export async function saveOverviewRange(range: Period) {
    if (!ranges.includes(range)) return;
    const userId = await requireUserId();
    await userPrefModel(await connectToDatabase()).updateOne({ userId }, { $set: { overviewRange: range } }, { upsert: true });
}

export async function recordOverviewExpand() {
    const userId = await requireUserId();
    const db = await connectToDatabase();
    await behaviorEventModel(db).create({ userId, at: new Date(), type: 'overview_expand_on_buy_day', path: '/dashboard' });
}
