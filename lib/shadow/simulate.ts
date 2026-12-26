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

import { capOf, gapsFromBars, markupFromGaps, markupWindowOn, LADDER_LOW_OFFSETS, LADDER_WEIGHTS } from '@/lib/order-calc';
import { addDays, dayOfWeek, isTradingDay } from '@/lib/nyse-calendar';

export type SimBar = { date: string; open: number; low: number; close: number };
export type LadderLeg = { leg: 1 | 2 | 3; weight: number; offset: number; limitCents: number };

export const SWEEP_MARKUP = 0.005;

const cents = (dollars: number) => Math.round(dollars * 100);
export const weekStartOf = (date: string) => addDays(date, -((dayOfWeek(date) + 6) % 7));
export function lastTradingDayOfWeek(date: string): string {
    const monday = weekStartOf(date);
    for (let k = 4; k >= 0; k--) if (isTradingDay(addDays(monday, k))) return addDays(monday, k);
    return date;
}

// The markup for a limit placed before the open of bar i (or of `date` when bar i is not there yet), with the window
// that was in force that day (R55: weeks before MARKUP_WINDOW_SINCE replay with the old 60)
const markupAt = (bars: SimBar[], i: number, date = bars[i]?.date) => markupFromGaps(gapsFromBars(bars, i - 1, markupWindowOn(date ?? '')));

/** What is known before the open of the buy date: the rule's limit and the ladder's legs. */
export function predictWeek(bars: SimBar[], buyDate: string): { predictedLimit: number; predictedLadder: LadderLeg[] } | null {
    // `before` = index of the first bar on or after the buy date: the bar before it is the last close known before
    // the buy date's open. With no bar from the buy date on yet, the newest bar counts only when it is the session
    // right before the buy date (no trading day missing in between), so the week can be predicted ahead of time.
    let before = bars.findIndex((b) => b.date >= buyDate);
    if (before < 0) before = bars.length;
    if (before < 1) return null;
    for (let d = addDays(bars[before - 1].date, 1); d < buyDate; d = addDays(d, 1)) {
        if (isTradingDay(d)) return null;
    }
    const P = cents(bars[before - 1].close);
    const mk = markupAt(bars, before, buyDate);
    const predictedLimit = capOf(P, mk);
    return {
        predictedLimit,
        predictedLadder: [
            { leg: 1, weight: LADDER_WEIGHTS[0], offset: mk, limitCents: predictedLimit },
            { leg: 2, weight: LADDER_WEIGHTS[1], offset: LADDER_LOW_OFFSETS[0], limitCents: capOf(P, LADDER_LOW_OFFSETS[0]) },
            { leg: 3, weight: LADDER_WEIGHTS[2], offset: LADDER_LOW_OFFSETS[1], limitCents: capOf(P, LADDER_LOW_OFFSETS[1]) },
        ],
    };
}

// A Day limit placed every morning from bar `from` at the previous close × (1 + markup), until it fills
function dailyLimitFill(bars: SimBar[], from: number, markup: (i: number) => number): number | null {
    for (let j = Math.max(from, 1); j < bars.length; j++) {
        const L = capOf(cents(bars[j - 1].close), markup(j));
        if (cents(bars[j].open) <= L) return cents(bars[j].open);
        if (cents(bars[j].low) <= L) return L;
    }
    return null;
}

export type WeekFills = { ruleFill: number; shadowFill: number };

/** Both fill prices (cents) for the week of `buyDate`, or null until the week is over and every leg has filled. */
export function settleWeek(bars: SimBar[], buyDate: string): WeekFills | null {
    const i = bars.findIndex((b) => b.date >= buyDate);
    const plan = predictWeek(bars, buyDate);
    if (i < 1 || !plan) return null;
    const last = lastTradingDayOfWeek(buyDate);
    const lastIdx = bars.findIndex((b) => b.date === last);
    if (lastIdx < 0) return null; // the week has not ended (or a bar is missing)

    const ruleFill = dailyLimitFill(bars, i, (j) => markupAt(bars, j));
    if (ruleFill === null) return null;

    const fills: { weight: number; price: number }[] = [{ weight: plan.predictedLadder[0].weight, price: ruleFill }];
    for (const leg of plan.predictedLadder.slice(1)) {
        let price: number | null = null;
        for (let j = i; j < lastIdx && price === null; j++) {
            if (cents(bars[j].open) <= leg.limitCents) price = cents(bars[j].open);
            else if (cents(bars[j].low) <= leg.limitCents) price = leg.limitCents;
        }
        if (price === null) price = dailyLimitFill(bars, lastIdx, () => SWEEP_MARKUP); // the sweep on the last day
        if (price === null) return null;
        fills.push({ weight: leg.weight, price });
    }
    const amount = fills.reduce((s, f) => s + f.weight, 0);
    const shares = fills.reduce((s, f) => s + f.weight / f.price, 0);
    return { ruleFill, shadowFill: Math.round(amount / shares) };
}

/** (rule − signal) / rule: positive when the signal bought cheaper. */
export const edgeOf = (f: WeekFills) => (f.ruleFill - f.shadowFill) / f.ruleFill;
