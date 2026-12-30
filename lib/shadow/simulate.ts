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
import { sessionReference, type SessionAdjustment, capOf, gapsFromBars, markupFromGaps, markupWindowOn, LADDER_LOW_OFFSETS, LADDER_WEIGHTS } from '@/lib/order-calc';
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

export type Prediction = { referenceCents?: number; referenceSplit?: number; predictedLimit: number; predictedLadder: LadderLeg[] };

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
        predictedLimit, referenceCents: P,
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
    function retry(from: number, sweep: boolean): number | null {
        for (let j = from; j < end; j++) {
            const prev = cents(sessionReference(bars[j - 1].close, split(bars[j]), bars[j].divCash));
            if (!prev) return null;
            const filled = execute(j, capOf(prev, sweep ? SWEEP_MARKUP : markupAt(bars, j)));
            if (filled !== null) return filled;
        }
        return null;
    }
    const ruleFill = standing(i, plan.predictedLimit) ?? retry(i + 1, false);
    if (!ruleFill) return null;
    const fills = [{ weight: plan.predictedLadder[0].weight, price: ruleFill }];
    for (const leg of plan.predictedLadder.slice(1)) {
        let price: number | null = null;
        for (let j = i; j < lastIdx && price === null; j++) price = standing(j, leg.limitCents);
        price ??= retry(lastIdx, true);
        if (!price) return null;
        fills.push({ weight: leg.weight, price });
    }
    const amount = fills.reduce((s, f) => s + f.weight, 0);
    const shares = fills.reduce((s, f) => s + f.weight / f.price, 0);
    return { ruleFill: Math.round(ruleFill), shadowFill: Math.round(amount / shares) };
}

/** (rule − signal) / rule: positive when the signal bought cheaper. */
export const edgeOf = (f: WeekFills) => (f.ruleFill - f.shadowFill) / f.ruleFill;
