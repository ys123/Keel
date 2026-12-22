'use server';

import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { userPrefModel } from '@/database/models/user-pref.model';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { requireUserId, requireUserIdForRead } from '@/lib/better-auth/auth';
import { readChartData, readWatchData, readWithholding, type ChartData, type WatchData } from '@/lib/chart/store';
import { isRateLimited } from '@/lib/rate-limit';
import { getTiingoIntraday, watchAdjustment } from '@/lib/market/tiingo';
import type { Adjustment } from '@/lib/chart/live';
import { lastCompleteSession } from '@/lib/market/freshness';
import { sessionDay, type IntradayBar } from '@/lib/chart/intraday';
import type { TiingoPlan } from '@/lib/tiingo-plan';
import { DEFAULT_WITHHOLDING, validWithholding } from '@/lib/chart/series';
import { readStockCard } from '@/lib/stock-store';
import { stockOrderLimit } from '@/lib/order-calc';
import { readPlanStatus, type PlanStatus } from '@/lib/chart/plan-status';
import { isChartView } from '@/lib/chart/view';
import { DEFAULT_COOLING_DAYS } from '@/lib/policy';

const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;

/** R27: one symbol's chart data for the signed-in user; null without daily bars (non-US, or Tiingo has none). */
export async function getChartData(symbol: string): Promise<ChartData | null> {
    const userId = await requireUserIdForRead();
    const s = String(symbol ?? '').trim().toUpperCase();
    if (!SYMBOL.test(s)) return null;
    return readChartData(userId, s).catch((e) => {
        console.warn('[chart] data unavailable', s, e instanceof Error ? e.message : e);
        return null;
    });
}

/** R28: this week's limit for a stock with a plan, in dollars: the stock order card's own number (same inputs, same
 *  function). null when there is no order this week or no fresh close. */
export async function getStockLimit(symbol: string): Promise<number | null> {
    try {
        const userId = await requireUserIdForRead();
        const s = String(symbol ?? '').trim().toUpperCase();
        if (!SYMBOL.test(s)) return null;
        const card = await readStockCard(userId, s);
        if (card.status.kind !== 'order' || !card.reference) return null;
        const L = stockOrderLimit(card.status.amountCents, { closeCents: card.reference.closeCents, markup: card.reference.markup, stale: card.reference.freshness.stale });
        return L === null ? null : L / 100;
    } catch {
        return null;
    }
}

export async function getWithholdingRate(): Promise<number> {
    try {
        return await readWithholding(await requireUserIdForRead());
    } catch {
        return DEFAULT_WITHHOLDING;
    }
}

/** Profile → buying settings → withholding rate (0% to 30% in 5% steps). A fact about the account, not a rule: no
 *  cooling-off. Logged for the review page like the funding day. */
export async function setWithholdingRate(rate: number): Promise<{ ok: true } | { ok: false; error: 'invalid' }> {
    const userId = await requireUserId();
    const value = validWithholding(rate);
    if (value === null) return { ok: false, error: 'invalid' };
    const old = await readWithholding(userId);
    const db = await connectToDatabase();
    await userPrefModel(db).updateOne({ userId }, { $set: { withholdingRate: value } }, { upsert: true });
    if (old !== value) await behaviorEventModel(db).create({ userId, type: 'rule_change', at: new Date(), data: { setting: 'withholding', old, value } });
    revalidatePath('/profile');
    revalidatePath('/stocks/[symbol]', 'page');
    revalidatePath('/market');
    return { ok: true };
}

/** R29: whether the symbol is in the plan (decision view) or not (watch view only). Out of the plan when unknown. */
export async function getPlanStatus(symbol: string): Promise<PlanStatus> {
    try {
        const userId = await requireUserIdForRead();
        const s = String(symbol ?? '').trim().toUpperCase();
        if (!SYMBOL.test(s)) return { inPlan: false, coolingDays: DEFAULT_COOLING_DAYS };
        return await readPlanStatus(userId, s);
    } catch {
        return { inPlan: false, coolingDays: DEFAULT_COOLING_DAYS };
    }
}

// A double click or a client in a loop is one switch, so the collection can't be flooded through this action
const SWITCH_REPEAT_MS = 2_000;
const lastSwitch = new Map<string, number>();

/** R29: the decision/watch switch on a stock page, logged for the review page (behavior_events view_switch). */
export async function recordViewSwitch(symbol: string, to: string): Promise<void> {
    try {
        const userId = await requireUserId();
        const s = String(symbol ?? '').trim().toUpperCase();
        if (!SYMBOL.test(s) || !isChartView(to)) return;
        const now = Date.now();
        if (now - (lastSwitch.get(userId) ?? 0) < SWITCH_REPEAT_MS) return;
        if (lastSwitch.size > 5000) lastSwitch.clear();
        lastSwitch.set(userId, now);
        const db = await connectToDatabase();
        await behaviorEventModel(db).create({ userId, type: 'view_switch', at: new Date(now), data: { symbol: s, to } });
    } catch { /* never break a page over a counter */ }
}

export type IntradayData = { day: string; bars: IntradayBar[]; plan: TiingoPlan; action?: Adjustment };

// Browser reads for visible charts, comparisons and close reconciliation. An uncached
// symbol spends the shared Tiingo budget. Initial daily history comes from the server.
const INTRADAY_LIMIT = { max: 60, windowS: 600 };   // Power refreshes once a minute: one open tab is 10 in 10 minutes
const WATCH_DATA_LIMIT = { max: 30, windowS: 600 };

/** R30: the one-day view's five-minute IEX bars (Tiingo), for the session in New York today or the last one. */
export async function getIntraday(symbol: string): Promise<IntradayData | null> {
    try {
        const userId = await requireUserIdForRead();
        const s = String(symbol ?? '').trim().toUpperCase();
        if (!SYMBOL.test(s)) return null;
        if (await isRateLimited(`intraday:${userId}`, INTRADAY_LIMIT.max, INTRADAY_LIMIT.windowS)) return null;
        const now = new Date();
        const day = sessionDay(now);
        const got = await getTiingoIntraday(s, day);
        if (!got) return null;
        const action = got.bars.length && day > lastCompleteSession(now) ? await watchAdjustment(s, day).catch(() => undefined) : undefined;
        return { day, bars: got.bars, plan: got.plan, action };
    } catch {
        return null;
    }
}

/** R30: another symbol's watch data, for the comparison lines (nothing from the ledger). */
export async function getWatchData(symbol: string): Promise<WatchData | null> {
    const userId = await requireUserIdForRead();
    const s = String(symbol ?? '').trim().toUpperCase();
    if (!SYMBOL.test(s)) return null;
    if (await isRateLimited(`watch-data:${userId}`, WATCH_DATA_LIMIT.max, WATCH_DATA_LIMIT.windowS)) return null;
    return readWatchData(userId, s).catch((e) => {
        console.warn('[chart] watch data unavailable', s, e instanceof Error ? e.message : e);
        return null;
    });
}
