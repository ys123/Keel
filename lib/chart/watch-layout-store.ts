import 'server-only';
// R68: user_prefs.watchLayout, read on the server for the first render and written through /api/background
// (saveWatchLayout), never as an automatic server action (see lib/background/registry.ts).
import { connectToDatabase } from '@/database/mongoose';
import { userPrefModel } from '@/database/models/user-pref.model';
import { layoutOrDefault, parseWatchLayout, type WatchLayout } from '@/lib/chart/watch-layout';

export async function readWatchLayout(userId: string): Promise<WatchLayout> {
    try {
        const db = await connectToDatabase();
        const pref = await userPrefModel(db).findOne({ userId }, { watchLayout: 1 }).lean();
        return layoutOrDefault(pref?.watchLayout);
    } catch {
        return layoutOrDefault(null);
    }
}

export async function writeWatchLayout(userId: string, raw: unknown): Promise<boolean> {
    const layout = parseWatchLayout(raw);
    if (!layout) return false;
    const db = await connectToDatabase();
    await userPrefModel(db).updateOne({ userId }, { $set: { watchLayout: layout } }, { upsert: true });
    return true;
}
