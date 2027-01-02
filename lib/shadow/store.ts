import 'server-only';
import { connectToDatabase } from '@/database/mongoose';
import { shadowPredictionModel } from '@/database/models/shadow-prediction.model';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { getDailyBarsResult } from '@/lib/market/daily-bars';
import { orderAdjustment } from '@/lib/market/reference';
import { lastCompleteSession } from '@/lib/market/freshness';
import { isTradingDay, nowInNewYork, buyDates } from '@/lib/nyse-calendar';
import { DEFAULT_SCHEDULE, shadowBuyDates, type PlanSchedule } from '@/lib/plan-dates';
import { readPlanSchedule } from '@/lib/plan-schedule';
import { readOrderSettings } from '@/lib/order-settings-store';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { evaluateGate, type GateResult } from '@/lib/shadow/gates';
import { SHADOW_SIGNALS, SHADOW_SYMBOLS, SHADOW_TESTS, type ShadowSignal } from '@/lib/shadow/signals';
import { edgeOf, lastTradingDayOfWeek, predictWeek, settleWeek, settleWeekExecutable, shouldRecordPrediction, weekStartOf, type LadderLeg, type Prediction, type SimBar } from '@/lib/shadow/simulate';
import { cycleOf } from '@/lib/review/cycle';
import { monthlyPlan } from '@/lib/order-calc';
import { monthEvidenceCents } from '@/lib/order-settings';

export type ShadowProgress = GateResult & {
    signal: ShadowSignal;
    symbol: string;
    pending: number;
    /** Settled weeks that could not be replayed as executable orders (no budget evidence, no bars, a
     *  missing session, a split, unfilled by Friday, or an old prediction whose terms cannot be
     *  reconstructed exactly). They are excluded from the gate and counted here, never zero-filled. */
    executableExcludedWeeks: number;
    // Only once the gate is passed: what the signal says for the newest predicted week
    suggestion: { buyDate: string; ladder: LadderLeg[] } | null;
};

// Enough sessions before every buy date for the markup window in force (R55: MARKUP_WINDOW gaps from MARKUP_WINDOW_SINCE)
const BARS_FROM = '2024-08-01';

// Called when /performance is read (no cron): records the prediction for every buy week on or after its buy
// date, and settles weeks that have ended. The buy dates follow the user's schedule (R15); a week already
// recorded is never rewritten when the schedule changes later (like R9, nothing is retroactive). A prediction only ever uses bars from before its buy date, so one
// recorded late still says what the signal would have said in time. C-10/L3-7: next week's prediction is
// never recorded during a preview before its buy date, and the buy date's own prediction is recorded only
// once that morning's session adjustment (split/distribution) is verified — in the buy date's finished
// bar, or fetched from the source that morning. If the source has not answered yet, nothing is written;
// the next read retries, so an unverified reference never occupies the formal record.
// Returns the finished bars per symbol, for the executable replay in getShadowProgress.
export async function syncShadow(schedule: PlanSchedule = DEFAULT_SCHEDULE): Promise<Map<string, SimBar[]>> {
    const db = await connectToDatabase();
    const Shadow = shadowPredictionModel(db);
    const dates = shadowBuyDates(nowInNewYork().date, schedule);
    const barsBySymbol = new Map<string, SimBar[]>();
    for (const symbol of SHADOW_SYMBOLS) {
        const result = await getDailyBarsResult(symbol, BARS_FROM).catch(() => null);
        if (!result) continue;
        // Finished sessions only: a bar for a session still trading must never settle a week or feed a prediction
        const done = lastCompleteSession();
        const bars = result.bars.filter((b) => b.date <= done && isTradingDay(b.date, schedule.closed));
        barsBySymbol.set(symbol, bars);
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
                const historical = bars.find(b => b.date === buyDate);
                const adjustment = historical ? { day: buyDate, split: historical.splitFactor ?? 1, dividend: historical.divCash ?? 0 }
                    : buyDate === nowInNewYork().date ? await orderAdjustment(symbol, bars.at(-1)?.date) : undefined;
                // L3-7: unverified adjustment (source not arrived / request failed / buy-date bar missing)
                // means preview only — do not write the formal record.
                if (!shouldRecordPrediction(buyDate, nowInNewYork().date, adjustment !== undefined)) continue;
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
    return barsBySymbol;
}

export async function getShadowProgress(): Promise<ShadowProgress[]> {
    let upcoming: string | undefined;
    let schedule: PlanSchedule = DEFAULT_SCHEDULE;
    let barsBySymbol = new Map<string, SimBar[]>();
    let userId: string | null = null;
    try {
        userId = await requireUserIdForRead();
        schedule = await readPlanSchedule(userId).catch(() => DEFAULT_SCHEDULE);
        barsBySymbol = await syncShadow(schedule);
        const ny = nowInNewYork();
        upcoming = shadowBuyDates(ny.date, schedule).find(d => d > ny.date || (d === ny.date && ny.minutes < 570));
    } catch (e) { console.warn('[shadow] sync failed', e instanceof Error ? e.message : e); }
    const db = await connectToDatabase();
    const Shadow = shadowPredictionModel(db);
    // B-6: the executable replay needs the week's budget. Evidence, in order: the budget frozen on the
    // marked order for that buy date; else the confirmed month amount allocated to that date by the same
    // monthlyPlan the order card uses. No evidence: the week is excluded from the gate, never replayed
    // on an invented budget.
    const settings = userId ? await readOrderSettings(userId).catch(() => null) : null;
    const markedBudget = new Map<string, number>();
    if (userId) {
        const marks = await behaviorEventModel(db).find({ userId, type: 'order_placed' }, { _id: 0, date: 1, ref: 1, data: 1 }).lean().catch(() => []);
        for (const m of marks) {
            const date = m.date ?? m.ref?.slice(0, 10);
            const budget = (m.data as { budgetCents?: unknown } | undefined)?.budgetCents;
            if (date && typeof budget === 'number' && Number.isSafeInteger(budget) && budget > 0) markedBudget.set(date, budget);
        }
    }
    const budgetFor = (buyDate: string, referenceCents: number): number | null => {
        const marked = markedBudget.get(buyDate);
        if (marked) return marked;
        if (!settings) return null;
        const c = cycleOf(buyDate, schedule);
        // N2: the month amount in force at the buy week's end (server-stamped monthHistory, as
        // review/store's planFor reads it) — backfilling the month afterwards must not manufacture a
        // budget week, and clearing it afterwards must not revoke one. Legacy amounts with no history
        // are grandfathered at their current value (monthEvidenceCents).
        const M = monthEvidenceCents(settings.monthHistory?.[c.key],
            Math.round(Number(settings.month[c.key] ?? '') * 100),
            lastTradingDayOfWeek(buyDate, schedule.closed));
        if (M === null || !(M > 0)) return null;
        const amount = monthlyPlan(M, buyDates(c.year, c.month, schedule.closed, schedule.funding), referenceCents)[buyDate]?.amount ?? 0;
        return amount > 0 ? amount : null;
    };
    const out: ShadowProgress[] = [];
    for (const signal of SHADOW_SIGNALS) {
        for (const symbol of SHADOW_SYMBOLS) {
            const rows = await Shadow.find({ signal, symbol }).sort({ weekStart: 1 }).lean();
            const settled = rows.filter((r) => r.ruleFillPrice && r.shadowFillPrice);
            const bars = barsBySymbol.get(symbol) ?? [];
            const executableEdges: number[] = [];
            let executableExcludedWeeks = 0;
            for (const r of settled) {
                let plan: Prediction | null = r.predictedLimit && r.predictedLadder ? {
                    referenceSplit: r.referenceSplit, predictedLimit: r.predictedLimit, predictedLadder: r.predictedLadder as LadderLeg[],
                    referenceCents: r.referenceCents ?? undefined, markup: r.markup ?? undefined,
                } : null;
                // Old predictions (before referenceCents/markup were stored): reconstruct from the bars and
                // accept only when the reconstructed limit equals the stored one exactly — proof the same
                // terms are recovered. The stored row is never rewritten; a mismatch excludes the week.
                if (plan && (plan.referenceCents === undefined || plan.markup === undefined)) {
                    const bar = bars.find((b) => b.date === r.buyDate);
                    const rebuilt = bar ? predictWeek(bars, r.buyDate, schedule.closed,
                        { day: r.buyDate, split: bar.splitFactor ?? 1, dividend: bar.divCash ?? 0 }) : null;
                    plan = rebuilt && rebuilt.predictedLimit === r.predictedLimit ? rebuilt : null;
                }
                const budget = plan?.referenceCents ? budgetFor(r.buyDate, plan.referenceCents) : null;
                const exec = plan && budget ? settleWeekExecutable(bars, r.buyDate, budget, plan, schedule.closed) : null;
                if (exec) executableEdges.push(exec.edge);
                else executableExcludedWeeks++;
            }
            const gate = evaluateGate(
                settled.map((r) => edgeOf({ ruleFill: r.ruleFillPrice!, shadowFill: r.shadowFillPrice! })),
                SHADOW_TESTS, executableEdges);
            const newest = rows.at(-1);
            out.push({
                ...gate,
                signal,
                symbol,
                pending: rows.length - settled.length,
                executableExcludedWeeks,
                suggestion: gate.passed && newest?.predictedLadder?.length === 3 && !newest.settledAt && newest.buyDate === upcoming ? { buyDate: newest.buyDate, ladder: newest.predictedLadder as LadderLeg[] } : null,
            });
        }
    }
    return out;
}
