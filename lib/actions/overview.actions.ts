'use server';

import { requireUserId } from '@/lib/better-auth/auth';
import { userPrefModel } from '@/database/models/user-pref.model';
import { connectToDatabase } from '@/database/mongoose';
import { ranges, type Period } from '@/lib/overview/holding';

export async function saveOverviewRange(range: Period) {
    if (!ranges.includes(range)) return;
    const userId = await requireUserId();
    await userPrefModel(await connectToDatabase()).updateOne({ userId }, { $set: { overviewRange: range } }, { upsert: true });
}
