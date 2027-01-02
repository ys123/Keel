// Replaying one buy week from daily bars (T9). Money in integer cents; bars in dollars as Tiingo stores them.
//
// The rule (the order card's single order, rules 1 and 2): before the open of the buy date, a Day limit at
// At Close × (1 + markup). It fills at the open when the open is at or under the limit, else at the limit when the
// day's low reaches it, else it is placed again the next day at that day's At Close. Not filled by the end of the
// available bars: not settled yet.
//
// The "ladder" signal (rule 3): 50% the same as the rule; 30% at −1% and 20% at −2% under the buy date's At Close,
// GTC until the week's last trading day. That morning unfilled legs are cancelled and the rest is bought like the
// rule, with a +0.5% limit. A leg fills at the open if the open is under its limit, else at its limit.
// Its fill price is the amount-weighted average: total amount / total shares.

import { productCents } from '@/lib/ledger/money';
import { sessionReference, type SessionAdjustment, capOf, gapsFromBars, ladderFor, markupFromGaps, markupWindowOn, orderFor, LADDER_LOW_OFFSETS, LADDER_WEIGHTS } from '@/lib/order-calc';
import { addDays, dayOfWeek, isTradingDay } from '@/lib/nyse-calendar';

export type SimBar = { date: string; open: number; low: number; close: number; splitFactor?: number; divCash?: number };
export type LadderLeg = { leg: 1 | 2 | 3; weight: number; offset: number; limitCents: number };

export const SWEEP_MARKUP = 0.005;

const cents = (dollars: number) => productCents(1, dollars);
export const weekStartOf = (date: string) => addDays(date, -((dayOfWeek(date) + 6) % 7));
export function lastTradingDayOfWeek(date: string, closed?: ReadonlySet<string>): string {
    const monday = weekStartOf(date);
    for (let k = 4; k >= 0; k--) if (isTradingDay(addDays(monday, k), closed)) return addDays(monday, k);
    return date;
}

// The markup for a limit placed before the open of bar i (or of `date` when bar i is not there yet), with the window
// that was in force that day (R55: weeks before MARKUP_WINDOW_SINCE replay with the old 60)
const split = (b: SimBar) => b.splitFactor ?? 1;
const markupAt = (bars: SimBar[], i: number, date = bars[i]?.date) => {
    const n = markupWindowOn(date);
    // Same raw bars and split-aware gaps as the order card, strictly before i.
    return markupFromGaps(gapsFromBars(bars, i - 1, n));
};

export type Prediction = { referenceSplit?: number; predictedLimit: number; predictedLadder: LadderLeg[]; referenceCents?: number; markup?: number };

/**
 * C-10/L3-7: a formal prediction may only be recorded on or after its buy date AND when the session
 * adjustment (split/distribution) for that morning is verified — already in the buy date's bar, or fetched
 * from the data source that morning. Recording next week's prediction during a Friday preview, or Monday
 * morning before the source has answered, would freeze an unverified reference (a $0.50 distribution not
 * yet deducted moves the limit 51c) and block the corrected record. Previews are display only.
 */
export const shouldRecordPrediction = (buyDate: string, today: string, adjustmentVerified = true): boolean =>
    buyDate <= today && adjustmentVerified;

/** What is known before the open of the buy date: the rule's limit and the ladder's legs. */
export function predictWeek(bars: SimBar[], buyDate: string, closed?: ReadonlySet<string>, action?: SessionAdjustment): Prediction | null {
    if (!isTradingDay(buyDate, closed)) return null;
    // `before` = index of the first bar on or after the buy date: the bar before it is the last close known before
    // the buy date's open. With no bar from the buy date on yet, the newest bar counts only when it is the session
    // right before the buy date (no trading day missing in between), so the week can be predicted ahead of time.
    let before = bars.findIndex((b) => b.date >= buyDate);
    if (before < 0) before = bars.length;
    if (before < 1) return null;
    for (let d = addDays(bars[before - 1].date, 1); d < buyDate; d = addDays(d, 1)) {
        if (isTradingDay(d, closed)) return null;
    }
    // Only announced adjustments are available before the open.
    const a = action?.day === buyDate ? action : undefined;
    const P = cents(sessionReference(bars[before - 1].close, a?.split, a?.dividend));
    if (P <= 0) return null;
    const mk = markupAt(bars, before, buyDate);
    const predictedLimit = capOf(P, mk);
    return {
        predictedLimit,
        referenceCents: P,
        markup: mk,
        ...(a && a.split !== 1 && { referenceSplit: a.split }),
        predictedLadder: [
            { leg: 1, weight: LADDER_WEIGHTS[0], offset: mk, limitCents: predictedLimit },
            { leg: 2, weight: LADDER_WEIGHTS[1], offset: LADDER_LOW_OFFSETS[0], limitCents: capOf(P, LADDER_LOW_OFFSETS[0]) },
            { leg: 3, weight: LADDER_WEIGHTS[2], offset: LADDER_LOW_OFFSETS[1], limitCents: capOf(P, LADDER_LOW_OFFSETS[1]) },
        ],
    };
}

// A price one fraction of a cent above a limit cannot execute at that limit.
function match(bar: SimBar, limit: number): number | null {
    if (bar.open <= limit / 100) return cents(bar.open);
    return bar.low <= limit / 100 ? limit : null;
}

export type WeekFills = { ruleFill: number; shadowFill: number };

/** Replay raw daily bars. Prices returned are per share as of the prediction. */
export function settleWeek(bars: SimBar[], buyDate: string, saved?: Prediction, closed?: ReadonlySet<string>): WeekFills | null {
    const i = bars.findIndex(b => b.date === buyDate);
    if (i < 1 || !isTradingDay(buyDate, closed)) return null;
    const plan = saved ?? predictWeek(bars, buyDate, closed, {
        day: buyDate, split: split(bars[i]), dividend: bars[i].divCash ?? 0,
    });
    if (!plan || plan.predictedLadder.length !== 3 || plan.predictedLimit <= 0) return null;
    const last = lastTradingDayOfWeek(buyDate, closed);
    // Require every session up to the sweep and any subsequent retries.
    // Stop at the first hole. A hole after all fills does not invalidate them.
    const units: number[] = [];
    let factor = 1 / (plan.referenceSplit ?? 1);
    let lastIdx = -1;
    let next = buyDate;
    let end = i;
    while (end < bars.length && bars[end].date === next) {
        const b = bars[end];
        if (![b.open, b.low, b.close, split(b)].every(x => x > 0 && Number.isFinite(x))) break;
        factor *= split(b);
        units[end] = factor;
        if (next === last) lastIdx = end;
        end++;
        do { next = addDays(next, 1); } while (!isTradingDay(next, closed));
    }
    if (lastIdx < 0) return null;

    // Compare in native cents on each session. Convert the execution back
    // to the original share basis before averaging legs on different dates.
    function execute(j: number, limit: number): number | null {
        const price = match(bars[j], limit);
        return price === null ? null : price * units[j];
    }
    const standing = (j: number, limit: number) => execute(j, Math.floor(limit / units[j] + 1e-9));
    // B-3: a share bought before an ex-dividend date receives that distribution; the effective price is
    // the fill price less dividend cash received through the week's last session. Without this, a
    // dividend week credited the ladder a fake edge (it buys later, after the price drop, and the rule's
    // dividend cash was never counted). divCash is per share on its ex date; units[] converts it to the
    // prediction's share basis, as execute() converts prices.
    const dividendAfter = (fillIdx: number): number => {
        let div = 0;
        for (let j = fillIdx + 1; j <= lastIdx; j++)
            if (bars[j].divCash) div += cents(bars[j].divCash!) * (units[j] ?? 1);
        return div;
    };
    const effective = (fill: { price: number; idx: number } | null): number | null => {
        if (!fill) return null;
        const price = fill.price - dividendAfter(fill.idx);
        return price > 0 ? price : null;
    };
    const standingAt = (j: number, limit: number) => {
        const price = standing(j, limit);
        return price === null ? null : { price, idx: j };
    };
    const retryAt = (from: number, sweep: boolean): { price: number; idx: number } | null => {
        for (let j = from; j < end; j++) {
            const prev = cents(sessionReference(bars[j - 1].close, split(bars[j]), bars[j].divCash));
            if (!prev) return null;
            const filled = execute(j, capOf(prev, sweep ? SWEEP_MARKUP : markupAt(bars, j)));
            if (filled !== null) return { price: filled, idx: j };
        }
        return null;
    };
    const ruleFill = effective(standingAt(i, plan.predictedLimit) ?? retryAt(i + 1, false));
    if (!ruleFill) return null;
    const fills = [{ weight: plan.predictedLadder[0].weight, price: ruleFill }];
    for (const leg of plan.predictedLadder.slice(1)) {
        let fill: { price: number; idx: number } | null = null;
        for (let j = i; j < lastIdx && fill === null; j++) fill = standingAt(j, leg.limitCents);
        fill ??= retryAt(lastIdx, true);
        const price = effective(fill);
        if (!price) return null;
        fills.push({ weight: leg.weight, price });
    }
    const amount = fills.reduce((s, f) => s + f.weight, 0);
    const shares = fills.reduce((s, f) => s + f.weight / f.price, 0);
    return { ruleFill: Math.round(ruleFill), shadowFill: Math.round(amount / shares) };
}

/** (rule − signal) / rule: positive when the signal bought cheaper. This is the IDEAL (continuous-amount)
 *  model: it ignores budget, whole shares and leg merging, so it is reported separately and can never
 *  unlock a suggestion on its own (C-09, lib/shadow/gates.ts). */
export const edgeOf = (f: WeekFills) => (f.ruleFill - f.shadowFill) / f.ruleFill;

export type ExecutableWeek = {
    /** Terminal value at the week's last close: shares × close + unspent cash, cents. Same deadline both sides. */
    ruleValueCents: number;
    shadowValueCents: number;
    /** (shadow − rule) / budget: positive when the ladder left the account worth more. Exactly 0 when the
     *  executable orders are the same order. */
    edge: number;
    identical: boolean;
    ruleShares: number;
    shadowShares: number;
};

/**
 * C-09: the ladder replayed as executable orders. Both sides go through the real order generator
 * (lib/order-calc.ts orderFor/ladderFor) with the same budget, whole shares, leg merging and limits, so a
 * budget where the ladder collapses into the single order contributes exactly zero — the ideal model above
 * reported ~71bp for that case. Unfilled ladder legs sweep on the last day like settleWeek; an unfilled
 * single order retries on later days with that day's reference, as the rule does. Fees are zero on both
 * sides (same broker); a split inside the week returns null (unknown, never zero).
 */
export function settleWeekExecutable(bars: SimBar[], buyDate: string, budgetCents: number, saved?: Prediction, closed?: ReadonlySet<string>): ExecutableWeek | null {
    const i = bars.findIndex((b) => b.date === buyDate);
    if (i < 1 || !isTradingDay(buyDate, closed) || !Number.isSafeInteger(budgetCents) || budgetCents < 1) return null;
    const plan = saved ?? predictWeek(bars, buyDate, closed, { day: buyDate, split: split(bars[i]), dividend: bars[i].divCash ?? 0 });
    if (!plan || plan.referenceCents === undefined || plan.markup === undefined) return null;
    const last = lastTradingDayOfWeek(buyDate, closed);
    const lastIdx = bars.findIndex((b) => b.date === last);
    if (lastIdx < i) return null;
    // L3-5: every session of the week must be present and consecutive — a missing Tuesday is unknown,
    // not a week that settles around the hole. And the deadline is the same for both sides: an order
    // still unfilled at Friday's close is not settled (never filled the next week and valued at Friday).
    {
        let expected = buyDate;
        for (let j = i; j <= lastIdx; j++) {
            if (bars[j].date !== expected) return null;
            if (split(bars[j]) !== 1 || ![bars[j].open, bars[j].low, bars[j].close].every((x) => x > 0 && Number.isFinite(x))) return null;
            do { expected = addDays(expected, 1); } while (!isTradingDay(expected, closed));
        }
    }
    const closeCents = cents(bars[lastIdx].close);
    // B-3: dividend cash received by shares held over an ex date inside the week is part of terminal value.
    const dividendCents = (shares: number, fillIdx: number): number => {
        let div = 0;
        for (let j = fillIdx + 1; j <= lastIdx; j++) if (bars[j].divCash) div += shares * cents(bars[j].divCash!);
        return div;
    };

    // The single order: Day limit on the buy date, retried with each later day's reference until it fills
    // or the week ends (unfilled at the deadline: not settled, null).
    const runSingle = (amount: number, from: number, sweep: boolean): { shares: number; spent: number; fillIdx: number } | null => {
        for (let j = from; j <= lastIdx; j++) {
            const P = j === i && !sweep ? plan.referenceCents! : cents(sessionReference(bars[j - 1].close, split(bars[j]), bars[j].divCash));
            if (P <= 0) return null;
            const mk = sweep ? SWEEP_MARKUP : j === i ? plan.markup! : markupAt(bars, j);
            const o = orderFor(amount, P, 'whole', mk);
            if (!o.ok || o.mode !== 'whole') return { shares: 0, spent: 0, fillIdx: j }; // budget cannot buy a whole share: cash stays cash
            const fill = match(bars[j], o.L);
            if (fill !== null) return { shares: o.n, spent: o.n * fill, fillIdx: j };
        }
        return null;
    };

    const rule = runSingle(budgetCents, i, false);
    if (!rule) return null;

    const ladder = ladderFor(budgetCents, plan.referenceCents, 'whole', plan.markup);
    const single = orderFor(budgetCents, plan.referenceCents, 'whole', plan.markup);
    const identical = ladder.legs.length === 1 && single.ok && ladder.legs[0].ok
        && ladder.legs[0].L === single.L && ladder.legs[0].mode === 'whole' && single.mode === 'whole'
        && ladder.legs[0].n === single.n;
    if (identical) {
        const value = rule.shares * closeCents + dividendCents(rule.shares, rule.fillIdx) + (budgetCents - rule.spent);
        return { ruleValueCents: value, shadowValueCents: value, edge: 0, identical: true, ruleShares: rule.shares, shadowShares: rule.shares };
    }

    let shadowShares = 0;
    let shadowSpent = 0;
    let shadowDividends = 0;
    for (const leg of ladder.legs) {
        if (!leg.ok || leg.mode !== 'whole') continue;
        let filled: { shares: number; spent: number; fillIdx: number } | null = null;
        if (leg.leg === 1) {
            const fill = match(bars[i], leg.L);
            if (fill !== null) filled = { shares: leg.n, spent: leg.n * fill, fillIdx: i };
            else filled = runSingle(leg.C, i + 1, false);
        } else {
            for (let j = i; j < lastIdx && !filled; j++) {
                const fill = match(bars[j], leg.L);
                if (fill !== null) filled = { shares: leg.n, spent: leg.n * fill, fillIdx: j };
            }
            filled ??= runSingle(leg.C, lastIdx, true);
        }
        if (!filled) return null;
        shadowShares += filled.shares;
        shadowSpent += filled.spent;
        shadowDividends += dividendCents(filled.shares, filled.fillIdx);
    }
    const ruleValueCents = rule.shares * closeCents + dividendCents(rule.shares, rule.fillIdx) + (budgetCents - rule.spent);
    const shadowValueCents = shadowShares * closeCents + shadowDividends + (budgetCents - shadowSpent);
    return {
        ruleValueCents, shadowValueCents, identical: false,
        edge: (shadowValueCents - ruleValueCents) / budgetCents,
        ruleShares: rule.shares, shadowShares,
    };
}
