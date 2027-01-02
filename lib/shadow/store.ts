import 'server-only';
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
import { edgeOf, predictWeek, settleWeek, shouldRecordPrediction, weekStartOf, type LadderLeg, type Prediction } from '@/lib/shadow/simulate';

export type ShadowProgress = GateResult & {
    signal: ShadowSignal;
    symbol: string;
    pending: number;
    // Only once the gate is passed: what the signal says for the newest predicted week
    suggestion: { buyDate: string; ladder: LadderLeg[] } | null;
};

// Enough sessions before every buy date for the markup window in force (R55: MARKUP_WINDOW gaps from MARKUP_WINDOW_SINCE)
const BARS_FROM = '2024-08-01';

// Called when /performance is read (no cron): records the prediction for every buy week on or after its buy
// date, and settles weeks that have ended. The buy dates follow the user's schedule (R15); a week already
// recorded is never rewritten when the schedule changes later (like R9, nothing is retroactive). A prediction only ever uses bars from before its buy date, so one
// recorded late still says what the signal would have said in time. C-10: next week's prediction is never
// recorded during a preview before its buy date — the session adjustment (split/distribution) is not known
// then, and a preview row would block the corrected formal record on the buy date itself.
export async function syncShadow(schedule: PlanSchedule = DEFAULT_SCHEDULE): Promise<void> {
    const db = await connectToDatabase();
    const Shadow = shadowPredictionModel(db);
    const dates = shadowBuyDates(nowInNewYork().date, schedule);
    for (const symbol of SHADOW_SYMBOLS) {
        const result = await getDailyBarsResult(symbol, BARS_FROM).catch(() => null);
        if (!result) continue;
        // Finished sessions only: a bar for a session still trading must never settle a week or feed a prediction
        const done = lastCompleteSession();
        const bars = result.bars.filter((b) => b.date <= done && isTradingDay(b.date, schedule.closed));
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
                    referenceCents: r.referenceCents ?? undefined, markup: r.markup ?? undefined,
                } });
            }
            for (const buyDate of dates) {
                const weekStart = weekStartOf(buyDate);
                if (have.has(weekStart)) continue;
                if (!shouldRecordPrediction(buyDate, nowInNewYork().date)) continue; // preview only, never persisted (C-10)
                const historical = bars.find(b => b.date === buyDate);
                const adjustment = historical ? { day: buyDate, split: historical.splitFactor ?? 1, dividend: historical.divCash ?? 0 }
                    : buyDate === nowInNewYork().date ? await orderAdjustment(symbol, bars.at(-1)?.date) : undefined;
                const p = predictWeek(bars, buyDate, schedule.closed, adjustment);
                if (!p) continue;
                const res = await Shadow.updateOne(
                    { signal, symbol, weekStart },
                    { $setOnInsert: { buyDate, referenceSplit: p.referenceSplit, referenceCents: p.referenceCents, markup: p.markup, predictedLimit: p.predictedLimit, predictedLadder: p.predictedLadder, ruleFillPrice: null, shadowFillPrice: null, createdAt: new Date(), settledAt: null } },
                    { upsert: true },
                );
                if (res.upsertedCount) open.set(weekStart, { buyDate, plan: p }); // else another request recorded it first: settle it next read
            }
            for (const [weekStart, { buyDate, plan }] of open) {
                const f = settleWeek(bars, buyDate, plan, schedule.closed);
                if (f) await Shadow.updateOne({ signal, symbol, weekStart, settledAt: null }, { $set: { ruleFillPrice: f.ruleFill, shadowFillPrice: f.shadowFill, settledAt: new Date() } });
            }
        }
    }
}

export async function getShadowProgress(): Promise<ShadowProgress[]> {
    let upcoming: string | undefined;
    try {
        const schedule = await requireUserIdForRead().then(readPlanSchedule).catch(() => DEFAULT_SCHEDULE);
        await syncShadow(schedule);
        const ny = nowInNewYork();
        upcoming = shadowBuyDates(ny.date, schedule).find(d => d > ny.date || (d === ny.date && ny.minutes < 570));
    } catch (e) { console.warn('[shadow] sync failed', e instanceof Error ? e.message : e); }
    const db = await connectToDatabase();
    const Shadow = shadowPredictionModel(db);
    const out: ShadowProgress[] = [];
    for (const signal of SHADOW_SIGNALS) {
        for (const symbol of SHADOW_SYMBOLS) {
            const rows = await Shadow.find({ signal, symbol }).sort({ weekStart: 1 }).lean();
            const settled = rows.filter((r) => r.ruleFillPrice && r.shadowFillPrice);
            const gate = evaluateGate(settled.map((r) => edgeOf({ ruleFill: r.ruleFillPrice!, shadowFill: r.shadowFillPrice! })), SHADOW_TESTS);
            const newest = rows.at(-1);
            out.push({
                ...gate,
                signal,
                symbol,
                pending: rows.length - settled.length,
                suggestion: gate.passed && newest?.predictedLadder?.length === 3 && !newest.settledAt && newest.buyDate === upcoming ? { buyDate: newest.buyDate, ladder: newest.predictedLadder as LadderLeg[] } : null,
            });
        }
    }
    return out;
}
