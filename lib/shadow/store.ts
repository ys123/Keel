import 'server-only';
import { accountTrial, CUTOFF, type Forecast } from './account';
import { connectToDatabase } from '@/database/mongoose';
import { shadowPredictionModel } from '@/database/models/shadow-prediction.model';
import { getDailyBarsResult } from '@/lib/market/daily-bars';
import { orderAdjustment } from '@/lib/market/reference';
import { lastCompleteSession } from '@/lib/market/freshness';
import { isTradingDay, nowInNewYork } from '@/lib/nyse-calendar';
import { DEFAULT_SCHEDULE, shadowBuyDates, type PlanSchedule } from '@/lib/plan-dates';
import { readPlanSchedule } from '@/lib/plan-schedule';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { evaluateGate, type GateResult } from '@/lib/shadow/gates';
import { SHADOW_SIGNALS, SHADOW_SYMBOLS, SHADOW_TESTS, type ShadowSignal } from '@/lib/shadow/signals';
import { edgeOf, predictWeek, settleWeek, weekStartOf, type LadderLeg, type Prediction } from '@/lib/shadow/simulate';

export type ShadowProgress = GateResult & {
    signal: ShadowSignal;
    symbol: string;
    pending: number;
    model?: 'ideal' | 'account';
    state?: 'preview' | 'confirmed' | 'unverified' | 'historical';
    misses?: { rule: number; ladder: number };
    backfilled?: number;
    // Only once the gate is passed: what the signal says for the newest predicted week
    suggestion: { buyDate: string; ladder: LadderLeg[] } | null;
};

// Enough sessions before every buy date for the markup window in force (R55: MARKUP_WINDOW gaps from MARKUP_WINDOW_SINCE)
const BARS_FROM = '2024-08-01';

// The shared series is illustrative. No future week can occupy a slot.
// Only a verified action at the cutoff can start a portfolio trial.
export async function syncShadow(schedule: PlanSchedule = DEFAULT_SCHEDULE, userId?: string) {
    const actual: ShadowProgress[] = [];
    const now = nowInNewYork();
    const db = await connectToDatabase();
    const Shadow = shadowPredictionModel(db);
    const dates = shadowBuyDates(nowInNewYork().date, schedule);
    for (const symbol of SHADOW_SYMBOLS) {
        const result = await getDailyBarsResult(symbol, BARS_FROM).catch(() => null);

        // Finished sessions only: a bar for a session still trading must never settle a week or feed a prediction
        const done = lastCompleteSession();
        const bars = (result?.bars ?? []).filter((b) => b.date <= done && isTradingDay(b.date, schedule.closed));
        const due = dates.includes(now.date) && now.minutes === CUTOFF;
        const action = due ? await orderAdjustment(symbol,bars.at(-1)?.date).catch(()=>undefined) : undefined;
        let forecast: Forecast | undefined;
        if (action?.day === now.date && Number.isFinite(action.split) && action.split > 0 &&
            Number.isFinite(action.dividend) && action.dividend >= 0) {
            const plan = predictWeek(bars,now.date,schedule.closed,action);
            if (plan) forecast = {plan,split:action.split,dividend:action.dividend};
        }
        for (const signal of SHADOW_SIGNALS) {
            const rows = await Shadow.find({ signal, symbol }).lean();
            const have = new Map(rows.map((r) => [r.weekStart, r]));
            // Weeks to settle, each on the buy date it was predicted for: a row recorded before a schedule change
            // (or whose week the schedule no longer has) is settled as recorded, never against a different day
            const open = new Map<string, { buyDate: string; plan: Prediction }>();
            for (const r of rows) {
                if (r.settledAt || !r.predictedLimit || !r.predictedLadder) continue;
                open.set(r.weekStart, { buyDate: r.buyDate, plan: {
                    referenceSplit: r.referenceSplit, predictedLimit: r.predictedLimit, predictedLadder: r.predictedLadder as LadderLeg[],
                } });
            }
            for (const buyDate of dates) {
                const weekStart = weekStartOf(buyDate);
                if (have.has(weekStart) || buyDate > now.date || (buyDate === now.date && now.minutes < CUTOFF)) continue;
                const historical = bars.find(b => b.date === buyDate);
                const adjustment = historical ? { day: buyDate, split: historical.splitFactor ?? 1, dividend: historical.divCash ?? 0 }
                    : buyDate === now.date ? action : undefined;
                if (buyDate < now.date && !historical) continue;
                const basis = historical ? 'historical' : forecast && buyDate === now.date ? 'confirmed' : 'unverified';
                const p = predictWeek(bars, buyDate, schedule.closed, adjustment);
                if (!p) continue;
                const res = await Shadow.updateOne(
                    { signal, symbol, weekStart },
                    { $setOnInsert: { buyDate, basis, referenceSplit: p.referenceSplit, predictedLimit: p.predictedLimit, predictedLadder: p.predictedLadder, ruleFillPrice: null, shadowFillPrice: null, createdAt: new Date(), settledAt: null } },
                    { upsert: true },
                );
                if (res.upsertedCount) open.set(weekStart, { buyDate, plan: p }); // else another request recorded it first: settle it next read
            }
            for (const [weekStart, { buyDate, plan }] of open) {
                const f = settleWeek(bars, buyDate, plan, schedule.closed);
                if (f) await Shadow.updateOne({ signal, symbol, weekStart, settledAt: null }, { $set: { ruleFillPrice: f.ruleFill, shadowFillPrice: f.shadowFill, settledAt: new Date() } });
            }
            if (userId) {
                const trial = await accountTrial(userId,signal,symbol,schedule,bars,forecast);
                const gate = trial?.gate ?? evaluateGate([],SHADOW_TESTS);
                const latest = trial?.current;
                const suggestion = latest && gate.passed && now.minutes < 570 && latest.shadow.length > 1
                    ? {buyDate:now.date,ladder:latest.shadow.map(l => ({
                        leg:(l.order as typeof l.order & {leg: 1|2|3}).leg, offset:0, limitCents:l.order.L, weight:l.budget/latest.amount,
                    }))} : null;
                const preview = dates.some(d=>d > now.date || (d === now.date && now.minutes < CUTOFF));
                actual.push({...gate,model:'account',signal,symbol,pending:trial?.pending ?? 0,suggestion,
                    state:latest ? 'confirmed' : preview ? 'preview' : 'unverified',
                    misses:{rule:trial?.orderMisses ?? 0,ladder:trial?.ladderMisses ?? 0}});
            }
        }
    }
    return actual;
}

export async function getShadowProgress(): Promise<ShadowProgress[]> {
    const userId = await requireUserIdForRead();
    const schedule = await readPlanSchedule(userId);
    const accounts = await syncShadow(schedule,userId).catch(() => {
        console.warn('[shadow] account sync unavailable');
        return [];
    });
    const db = await connectToDatabase();
    const Shadow = shadowPredictionModel(db);
    const out: ShadowProgress[] = [];
    for (const signal of SHADOW_SIGNALS) {
        for (const symbol of SHADOW_SYMBOLS) {
            const rows = await Shadow.find({signal,symbol}).sort({weekStart:1}).lean();
            const settled = rows.filter(r => r.ruleFillPrice && r.shadowFillPrice);
            const gate = evaluateGate(settled.map(r => edgeOf({ruleFill:r.ruleFillPrice!,shadowFill:r.shadowFillPrice!})),SHADOW_TESTS);
            out.push({...gate,model:'ideal',state:'historical',signal,symbol,pending:rows.length-settled.length,
                backfilled:rows.filter(r=>r.basis !== 'confirmed').length,suggestion:null});
        }
    }
    return [...out,...accounts];
}
