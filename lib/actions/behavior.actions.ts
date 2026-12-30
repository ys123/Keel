'use server';

import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { userPrefModel } from '@/database/models/user-pref.model';
import { fillModel } from '@/database/models/ledger.model';
import { requireUserId, requireUserIdForRead } from '@/lib/better-auth/auth';
import { defaultCompare, readMarketState, type MarketState } from '@/lib/watch-store';
import { roleAccount } from '@/lib/portfolio';

const PATH = /^\/[A-Za-z0-9/_.-]{0,100}$/;
const PROMPT_DAYS = 14;

// The same user and path again within this window is one page view (a double effect, a refresh, a client in a loop),
// so the collection can't be flooded through this action.
const REPEAT_MS = 10_000;
const MAX_RECENT = 5000;
const recentViews = new Map<string, number>();

function isRepeat(userId: string, path: string, now = Date.now()): boolean {
    const key = `${userId} ${path}`;
    const last = recentViews.get(key);
    if (last !== undefined && now - last < REPEAT_MS) return true;
    recentViews.delete(key);
    if (recentViews.size >= MAX_RECENT) {
        for (const [k, t] of recentViews) if (now - t >= REPEAT_MS) recentViews.delete(k);
        if (recentViews.size >= MAX_RECENT) recentViews.delete(recentViews.keys().next().value!);
    }
    recentViews.set(key, now);
    return false;
}

// One server-side row per signed-in page load, sent by the app shell on each navigation. Nothing leaves the server.
export async function recordPageView(path: string): Promise<void> {
    try {
        const userId = await requireUserId();
        const clean = String(path ?? '').split('?')[0];
        if (!PATH.test(clean)) return;
        if (isRepeat(userId, clean)) return;
        const db = await connectToDatabase();
        const pref = await userPrefModel(db).findOne({ userId }, {focusMode:1,focusHidesMarket:1}).lean();
        const focusMode = pref?.focusMode === true;
        await behaviorEventModel(db).create({ userId, type: 'page_view', at: new Date(), path: clean,
            data: { focusMode, marketHidden: focusMode && pref?.focusHidesMarket === true } });
    } catch { /* never break a page over a counter */ }
}

export async function getFocusMode(): Promise<boolean> {
    try {
        const userId = await requireUserIdForRead();
        const db = await connectToDatabase();
        const pref = await userPrefModel(db).findOne({ userId }).lean();
        return !!pref?.focusMode;
    } catch {
        return false;
    }
}

export async function setFocusMode(on: boolean): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    const value = on === true;
    const db = await connectToDatabase();
    const before = await userPrefModel(db).findOneAndUpdate({ userId }, { $set: { focusMode: value } },
        { upsert: true, returnDocument: 'before' }).lean();
    if ((before?.focusMode === true) === value) return {ok:true};
    await behaviorEventModel(db).create({ userId, type: 'rule_change', at: new Date(), data: { setting: 'focusMode', value } });
    for (const p of ['/profile', '/watchlist', '/performance']) revalidatePath(p);
    revalidatePath('/stocks/[symbol]', 'page');
    return { ok: true };
}

export type RegretPrompt = { id: string; date: string; symbol: string; qty: number; price: number };

// The newest buy in the last two weeks that has no regret answer yet (an answer or a skip), for the order card.
export async function getRegretPrompt(): Promise<RegretPrompt | null> {
    try {
        const userId = await requireUserIdForRead();
        const db = await connectToDatabase();
        const since = new Date(Date.now() - PROMPT_DAYS * 24 * 3600_000).toISOString().slice(0, 10);
        const fills = await fillModel(db).find({ userId, account: await roleAccount(userId, 'etf'), qty: { $gt: 0 }, reinvestment: { $ne: true }, effectiveDate: { $gte: since } }).sort({ effectiveDate: -1 }).limit(10).lean();
        if (!fills.length) return null;
        const answered = new Set((await behaviorEventModel(db).find({ userId, type: 'regret_score', ref: { $in: fills.map((f) => String(f._id)) } }, { ref: 1 }).lean()).map((e) => e.ref));
        const f = fills.find((x) => !answered.has(String(x._id)));
        return f ? { id: String(f._id), date: f.effectiveDate, symbol: f.symbol, qty: f.qty, price: f.price } : null;
    } catch {
        return null;
    }
}

// score 1 (calm) to 5 (regret), or null to skip; asked once per fill
export async function recordRegret(fillId: string, score: number | null): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    if (score !== null && !(Number.isInteger(score) && score >= 1 && score <= 5)) return { ok: false };
    const db = await connectToDatabase();
    const fill = await fillModel(db).findOne({ _id: String(fillId), userId }).lean().catch(() => null);
    if (!fill || fill.reinvestment) return { ok: false };
    try {
        await behaviorEventModel(db).create({ userId, type: 'regret_score', at: new Date(), ref: String(fill._id), date: fill.effectiveDate, score });
    } catch (e) {
        if ((e as { code?: number })?.code !== 11000) throw e;
    }
    revalidatePath('/performance');
    return { ok: true };
}

/** R30: the recovery prompt on /market, answered (or dismissed): asked once per trigger. "Yes" puts /market and the
 *  watch view under focus mode. Logged as a rule change for the review page. */
export async function answerWatchRecovery(hide: boolean): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    const db = await connectToDatabase();
    const set: Record<string, unknown> = { watchPromptAt: new Date() };
    if (hide === true) set.focusHidesMarket = true;
    await userPrefModel(db).updateOne({ userId }, { $set: set }, { upsert: true });
    if (hide !== true) return { ok: true };
    await behaviorEventModel(db).create({ userId, type: 'rule_change', at: new Date(), data: { setting: 'focusHidesMarket', value: true } });
    revalidatePath('/market');
    revalidatePath('/profile');
    return { ok: true };
}

/** Profile → focus mode: whether focus mode hides /market and the watch view too (R30). */
export async function setFocusHidesMarket(on: boolean): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    const value = on === true;
    const db = await connectToDatabase();
    await userPrefModel(db).updateOne({ userId }, { $set: { focusHidesMarket: value } }, { upsert: true });
    await behaviorEventModel(db).create({ userId, type: 'rule_change', at: new Date(), data: { setting: 'focusHidesMarket', value } });
    revalidatePath('/market');
    revalidatePath('/profile');
    return { ok: true };
}

export async function getFocusHidesMarket(): Promise<boolean> {
    try {
        const userId = await requireUserIdForRead();
        const db = await connectToDatabase();
        return (await userPrefModel(db).findOne({ userId }).lean())?.focusHidesMarket === true;
    } catch {
        return false;
    }
}

/** R30: the recovery prompt was shown (once per trigger). No revalidation, so the prompt on screen stays until answered. */
export async function markWatchRecoveryAsked(): Promise<void> {
    try {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        await userPrefModel(db).updateOne({ userId }, { $set: { watchPromptAt: new Date() } }, { upsert: true });
    } catch { /* the prompt may show once more */ }
}

/** R30: what /market needs: hidden under focus mode, the recovery prompt, recent symbols, the default comparison. */
export async function getMarketState(): Promise<MarketState> {
    try {
        return await readMarketState(await requireUserIdForRead());
    } catch {
        return { hidden: false, ask: false, recent: [], compare: defaultCompare([]) };
    }
}
