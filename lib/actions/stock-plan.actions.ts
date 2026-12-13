'use server';

import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { decisionModel } from '@/database/models/decision.model';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { requireUserId, requireUserIdForRead } from '@/lib/better-auth/auth';
import { DEFAULT_POLICY } from '@/lib/policy';
import { readPolicyVersions } from '@/lib/policy-store';
import { proposePolicy } from '@/lib/actions/policy.actions';
import { isUsEtp } from '@/lib/actions/finnhub.actions';
import { isRateLimited } from '@/lib/rate-limit';
import { readReasons, readStockCard, readStockSymbols, readStockCards, readStockHistory, readStockReviews, type StockReview, type ReasonVersion, type StockCard } from '@/lib/stock-store';
import { getBaseRates } from '@/lib/market/base-rates';
import type { BaseRates } from '@/lib/base-rates';
import { validateReason, validStockPlan, type ReasonError } from '@/lib/stock-plan';
import { nowInNewYork } from '@/lib/nyse-calendar';

const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;
const clean = (raw: unknown) => String(raw ?? '').trim().toUpperCase();
const PATHS = ['/plan', '/dashboard', '/performance', '/profile'];

export type StockPanel = StockCard & { reasons: ReasonVersion[]; isFund: boolean };

/** The stock page's "my plan" panel. */
export async function getStockPanel(symbol: string): Promise<StockPanel | null> {
    const userId = await requireUserIdForRead();
    const s = clean(symbol);
    if (!SYMBOL.test(s)) return null;
    const [card, reasons, fund] = await Promise.all([readStockCard(userId, s, new Date(), false), readReasons(userId, s), isUsEtp(s).catch(() => false)]);
    return { ...card, reasons, isFund: fund };
}

export type StockOrderCard = StockCard & { rates: BaseRates | null };

/** The stock group on /plan (R26): one card per stock with a plan or a reason card, ETFs above it. */
export async function getStockCards(): Promise<StockOrderCard[]> {
    try {
        const userId = await requireUserIdForRead();
        const cards = await readStockCards(userId);
        return await Promise.all(cards.map(async (c) => ({
            ...c,
            rates: c.status.kind === 'order' ? await getBaseRates(c.symbol).catch(() => null) : null,
        })));
    } catch {
        return [];
    }
}

/** R66: Profile → plan → stock plans: every stock with a plan (in force or cooling off) or a reason card. */
export async function getStockPlanPanels(): Promise<StockPanel[]> {
    try {
        const userId = await requireUserIdForRead();
        const cards = await readStockCards(userId, new Date(), false);
        return await Promise.all(cards.map(async (c) => ({ ...c, reasons: await readReasons(userId, c.symbol), isFund: false })));
    } catch {
        return [];
    }
}

export type StockPlanInput = { lossBudget: string; totalBuys: number; startWeek: string } | null;
export type StockPlanResult =
    | { ok: true; version: number; effectiveAt: string }
    | { ok: false; error: 'invalid' | 'notStock' | 'reason' | 'unchanged' | 'rateLimited' | 'failed' };

/**
 * Sets (or with null, removes) a stock's plan. It is part of the investment policy, so it becomes a new policy version
 * with a reason and takes effect after the cooling-off period in force; until then the old plan keeps applying.
 */
export async function proposeStockPlan(symbol: string, input: StockPlanInput, reason: string): Promise<StockPlanResult> {
    const userId = await requireUserId();
    const s = clean(symbol);
    if (!SYMBOL.test(s)) return { ok: false, error: 'invalid' };
    let plan = null;
    if (input !== null) {
        const dollars = String(input?.lossBudget ?? '').trim();
        if (!/^\d{1,8}(\.\d{1,2})?$/.test(dollars)) return { ok: false, error: 'invalid' };
        plan = validStockPlan({ symbol: s, lossBudgetCents: Math.round(Number(dollars) * 100), totalBuys: Number(input?.totalBuys), startWeek: input?.startWeek });
        if (!plan) return { ok: false, error: 'invalid' };
    }
    if (await isRateLimited(`stock-plan:${userId}`, 20, 600)) return { ok: false, error: 'rateLimited' };
    // Funds go in the ETF basket (Profile); a stock plan is for a single stock
    if (plan && await isUsEtp(s).catch(() => false)) return { ok: false, error: 'notStock' };
    const versions = await readPolicyVersions(userId);
    const base = versions.at(-1)?.settings ?? DEFAULT_POLICY;
    const stockPlans = [...base.stockPlans.filter((p) => p.symbol !== s), ...(plan ? [plan] : [])];
    const res = await proposePolicy({ ...base, stockPlans }, reason);
    if (res.ok) {
        for (const p of [...PATHS, `/stocks/${s}`]) revalidatePath(p);
        return { ok: true, version: res.version.version, effectiveAt: res.version.effectiveAt };
    }
    if (res.error === 'reason' || res.error === 'unchanged' || res.error === 'rateLimited') return { ok: false, error: res.error };
    return { ok: false, error: res.error === 'stockPlans' ? 'invalid' : 'failed' };
}

/** Saves a reason card as a new version; earlier versions stay. A condition that mentions a price is refused. A fund
 *  gets none: the stock side (and the /ledger stock audit group) is for single stocks only. */
export async function saveReasonCard(symbol: string, card: { why: string; invalidators: string[]; checklist: string[] }): Promise<{ ok: true; version: number } | { ok: false; error: ReasonError | 'invalid' | 'notStock' | 'rateLimited' }> {
    const userId = await requireUserId();
    const s = clean(symbol);
    if (!SYMBOL.test(s)) return { ok: false, error: 'invalid' };
    const checked = validateReason(card);
    if (!checked.ok) return { ok: false, error: checked.error };
    if (await isRateLimited(`reason-card:${userId}`, 20, 600)) return { ok: false, error: 'rateLimited' };
    if (await isUsEtp(s).catch(() => false)) return { ok: false, error: 'notStock' };
    const db = await connectToDatabase();
    const Decision = decisionModel(db);
    // Two saves at once take the same next number; the unique index keeps the first, and the second takes the next
    for (let attempt = 0; attempt < 3; attempt++) {
        const last = await Decision.findOne({ userId, symbol: s }, { version: 1 }).sort({ version: -1 }).lean();
        const version = (last?.version ?? 0) + 1;
        try {
            await Decision.create({ userId, symbol: s, version, ...checked.card, createdAt: new Date() });
        } catch (e) {
            if ((e as { code?: number })?.code === 11000) continue;
            throw e;
        }
        for (const p of [...PATHS, `/stocks/${s}`]) revalidatePath(p);
        return { ok: true, version };
    }
    return { ok: false, error: 'invalid' };
}

/** The review card's answer: the reason still holds, or it no longer does. Recorded only; nothing is sold or suggested.
 *  `drawdown` comes from the page, so it is only kept as a number between −100% and 0; the stock must be one on the
 *  user's stock side, and answers are rate limited like the other writes here. */
export async function answerStockReview(symbol: string, verdict: 'holds' | 'broken', drawdown: number): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    const s = clean(symbol);
    if (!SYMBOL.test(s) || (verdict !== 'holds' && verdict !== 'broken')) return { ok: false };
    if (await isRateLimited(`stock-review:${userId}`, 20, 600)) return { ok: false };
    if (!(await readStockSymbols(userId)).includes(s)) return { ok: false };
    const dd = typeof drawdown === 'number' && Number.isFinite(drawdown) ? Math.round(Math.min(0, Math.max(-1, drawdown)) * 10_000) / 10_000 : null;
    const db = await connectToDatabase();
    const last = await decisionModel(db).findOne({ userId, symbol: s }, { version: 1 }).sort({ version: -1 }).lean();
    await behaviorEventModel(db).create({
        userId, type: 'stock_review', at: new Date(), date: nowInNewYork().date,
        data: { symbol: s, verdict, decisionVersion: last?.version ?? null, drawdown: dd },
    });
    revalidatePath('/dashboard');
    revalidatePath('/performance');
    return { ok: true };
}

/** Symbols on the stock side, for the separate stock group of /ledger's entry audit. */
export async function getStockSymbols(): Promise<string[]> {
    const userId = await requireUserIdForRead();
    return readStockSymbols(userId).catch(() => []);
}

export async function getStockHistory() {
    const userId = await requireUserIdForRead();
    return readStockHistory(userId).catch(() => []);
}

/** Overview's review cards: stocks 30% or more under their average cost, not reviewed in the last 30 days. */
export async function getStockReviews(): Promise<StockReview[]> {
    try {
        return await readStockReviews(await requireUserIdForRead());
    } catch {
        return [];
    }
}
