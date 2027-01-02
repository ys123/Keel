// Per-cycle review (R36, requirements §10 and §13). Pure: no database, no clock. lib/review/store.ts reads the ledger,
// the stored daily bars and the user's schedule and hands them in.
//
// A cycle runs from its d1 (first trading day after the funding day) to the day before the next cycle's d1, as
// lib/nyse-calendar.ts lays it out from the user's funding-day history and extra closed days (the same schedule /plan
// uses; R17 merges move a buy, never a cycle boundary). Per account and symbol:
//   A  = Σ(amount without fees) / Σ shares              cycle average price (fees listed apart)
//   B  = n / Σ(1/P_i)                                  daily average: P_i = close of each of the n trading days
//   p1 = open on d1
//   timing gap      = (A − B) × Q   (positive: paid more than buying every day would have)
//   split vs lump   = (p1 − A) × Q  (positive: buying weekly saved money against buying it all on d1)
// Prices and share counts are split-adjusted to the cycle's last day (splitFactor), never dividend-adjusted.

import { markupWindowOn } from '@/lib/order-calc';
import { cycleStart, FIRST_CYCLE, isTradingDay, addDays, buyDates, shiftMonth } from '@/lib/nyse-calendar';
import type { PlanSchedule } from '@/lib/plan-dates';
import type { LedgerAccount } from '@/lib/ledger/types';
import type { AnnualEntry } from '@/lib/review/annual';
import { MIGRATED_ETF_ID } from '@/lib/portfolio-rules';

export type CycleFill = { account: LedgerAccount; symbol: string; date: string; qty: number; amountCents: number; feesCents: number; reinvestment?: boolean };
export type CycleBar = { date: string; open: number; close: number; splitFactor?: number };

export type CycleStatus = 'done' | 'running' | 'incomplete';

export type CycleRow = {
    key: string;          // 'YYYY-MM'
    d1: string;
    next: string;         // the next cycle's d1 (exclusive end)
    account: LedgerAccount;
    symbol: string;
    status: CycleStatus;  // running = not over yet; incomplete = a trading day's bar is missing
    buys: number;
    offPlan: number;      // buys on a day that is not one of the cycle's buy dates
    qty: number;          // Q, split-adjusted
    feesCents: number;
    avgA: number | null;
    avgB: number | null;
    p1: number | null;
    tradingDays: number;
    timingUsd: number | null;
    splitVsLumpUsd: number | null;
    /** R55: the limit markup window in force through the cycle; null when it changed inside the cycle */
    markupWindow: number | null;
    /** R60: the row is the ETF plan's (its account is the ETF Portfolio's): only those have planned buy dates */
    onPlan: boolean;
};

export type CycleBounds = { key: string; year: number; month: number; d1: string; next: string };

const pad = (n: number) => String(n).padStart(2, '0');

/** Cycle y-m on this schedule, without the FIRST_CYCLE cut-off (a review may look at fills from before the plan). */
export function cycleBounds(y: number, m: number, schedule: PlanSchedule): CycleBounds {
    return { key: `${y}-${pad(m)}`, year: y, month: m, d1: cycleStart(y, m, schedule.closed, schedule.funding), next: cycleStart(...shiftMonth(y, m, 1), schedule.closed, schedule.funding) };
}

// A later funding day leaves a gap in the scheduled buys. For
// attribution only, keep that interval with the preceding cycle as
// off-plan. The actual order schedule and past buy dates stay unchanged.
/** The cycle a date falls in: d1 ≤ date < next. */
export function cycleOf(date: string, schedule: PlanSchedule): CycleBounds {
    const [y, m] = date.split('-').map(Number);
    for (let k = 0; k >= -2; k--) {
        const [cy, cm] = shiftMonth(y, m, k);
        const c = cycleBounds(cy, cm, schedule);
        if (c.d1 <= date && date < c.next) return c;
    }
    // A date before this month's d1 and after last month's end cannot happen: the cycles tile the calendar
    const [py, pm] = shiftMonth(y, m, -1);
    return cycleBounds(py, pm, schedule);
}

/** Trading days of a cycle: [d1, next). */
export function cycleTradingDays(c: Pick<CycleBounds, 'd1' | 'next'>, closed: ReadonlySet<string>): string[] {
    const out: string[] = [];
    for (let d = c.d1; d < c.next; d = addDays(d, 1)) if (isTradingDay(d, closed)) out.push(d);
    return out;
}

/** B = n / Σ(1/P_i). */
export const dailyAverage = (closes: readonly number[]): number | null =>
    closes.length && closes.every((p) => p > 0) ? closes.length / closes.reduce((s, p) => s + 1 / p, 0) : null;

/** Split factor taking a price on `date` to the basis of the cycle's last day: the product of the splits after it. */
function splitFactorAfter(date: string, bars: readonly CycleBar[]): number {
    let f = 1;
    for (const b of bars) if (b.date > date && b.splitFactor && b.splitFactor > 0 && b.splitFactor !== 1) f *= b.splitFactor;
    return f;
}

/** Gross amount of a buy in cents, without fees: the broker's amount is negative and includes them. */
const grossCents = (f: CycleFill) => -f.amountCents - Math.abs(f.feesCents);

export function reviewOneCycle(c: CycleBounds, account: LedgerAccount, symbol: string, fills: readonly CycleFill[], bars: readonly CycleBar[], schedule: PlanSchedule, today: string, planAccount: string | null = MIGRATED_ETF_ID): CycleRow {
    const buys = fills.filter((f) => f.qty > 0 && f.amountCents < 0 && !f.reinvestment && f.date >= c.d1 && f.date < c.next);
    const days = cycleTradingDays(c, schedule.closed);
    const inCycle = bars.filter((b) => b.date >= c.d1 && b.date < c.next);
    const byDate = new Map(inCycle.map((b) => [b.date, b]));
    // The plan buys in the ETF Portfolio (R60; Schwab before); another account's trades are never off-plan buys of
    // this plan (R10, as lib/behavior-review.ts counts them)
    const onPlan = planAccount !== null && account === planAccount;
    const planned = onPlan && c.key >= FIRST_CYCLE ? new Set(buyDates(c.year, c.month, schedule.closed, schedule.funding)) : null;

    let qty = 0;
    let gross = 0;
    let fees = 0;
    // C-08: aggregate in a fixed order and round the share total to 6 decimals (the ledger's aggregation
    // precision, lib/ledger/money.ts), so splitting or reordering same-price fills cannot move the average
    // by float tail noise and flip a protocol boundary.
    for (const f of [...buys].sort((a, b) => a.date.localeCompare(b.date) || a.qty - b.qty || a.amountCents - b.amountCents)) {
        qty += f.qty * splitFactorAfter(f.date, inCycle);
        gross += grossCents(f);
        fees += Math.abs(f.feesCents);
    }
    qty = Math.round(qty * 1e6) / 1e6;
    const base: CycleRow = {
        key: c.key, d1: c.d1, next: c.next, account, symbol, status: 'done', buys: buys.length,
        offPlan: planned ? buys.filter((f) => !planned.has(f.date)).length : 0,
        qty, feesCents: fees, avgA: qty > 0 ? gross / 100 / qty : null, avgB: null, p1: null, tradingDays: days.length,
        timingUsd: null, splitVsLumpUsd: null, markupWindow: cycleMarkupWindow(c), onPlan,
    };
    if (today < c.next) return { ...base, status: 'running' };
    if (days.some((d) => !byDate.has(d))) return { ...base, status: 'incomplete' };

    const closes = days.map((d) => byDate.get(d)!.close / splitFactorAfter(d, inCycle));
    const B = dailyAverage(closes);
    const d1Bar = byDate.get(c.d1);
    const p1 = d1Bar ? d1Bar.open / splitFactorAfter(c.d1, inCycle) : null;
    const A = base.avgA;
    return {
        ...base, avgB: B, p1,
        // Money differences are reported to the cent; sub-cent float residue is noise, not a gap (C-08).
        timingUsd: A !== null && B !== null ? Math.round((A - B) * qty * 100) / 100 : null,
        splitVsLumpUsd: A !== null && p1 !== null ? Math.round((p1 - A) * qty * 100) / 100 : null,
    };
}

/** R55: the markup window in force on every day of the cycle [d1, next), or null when MARKUP_WINDOW_SINCE falls inside it. */
export function cycleMarkupWindow(c: Pick<CycleBounds, 'd1' | 'next'>): number | null {
    const first = markupWindowOn(c.d1);
    return markupWindowOn(addDays(c.next, -1)) === first ? first : null;
}

/**
 * Every cycle with at least one buy, per account and symbol, newest first. `today` is New York's date: the cycle that
 * holds it is still running and gets no verdict.
 */
export function reviewCycles(fills: readonly CycleFill[], barsBySymbol: Readonly<Record<string, readonly CycleBar[]>>, schedule: PlanSchedule, today: string, planAccount: string | null = MIGRATED_ETF_ID): CycleRow[] {
    const groups = new Map<string, { account: LedgerAccount; symbol: string; cycles: Map<string, CycleBounds>; fills: CycleFill[] }>();
    for (const f of fills) {
        if (!(f.qty > 0) || f.amountCents >= 0 || f.reinvestment) continue;
        const symbol = f.symbol.toUpperCase();
        const id = `${f.account}:${symbol}`;
        let g = groups.get(id);
        if (!g) groups.set(id, (g = { account: f.account, symbol, cycles: new Map(), fills: [] }));
        g.fills.push({ ...f, symbol });
        const c = cycleOf(f.date, schedule);
        g.cycles.set(c.key, c);
    }
    const rows: CycleRow[] = [];
    for (const g of groups.values()) {
        const bars = [...(barsBySymbol[g.symbol] ?? [])].sort((a, b) => a.date.localeCompare(b.date));
        for (const c of g.cycles.values()) rows.push(reviewOneCycle(c, g.account, g.symbol, g.fills, bars, schedule, today, planAccount));
    }
    return rows.sort((a, b) => b.key.localeCompare(a.key) || a.account.localeCompare(b.account) || a.symbol.localeCompare(b.symbol));
}

export type CycleTotals = { cycles: number; timingUsd: number; splitVsLumpUsd: number; feesCents: number; meanTimingUsd: number | null; meanSplitVsLumpUsd: number | null };

/** Sum and mean over the finished cycles (running and incomplete ones are left out). C-06: the sample unit is
 *  the funding cycle, so three symbols bought in one cycle are one cycle, not three; the means divide by the
 *  number of distinct (account, cycle) pairs while the dollar sums still add every symbol row. */
export function cycleTotals(rows: readonly CycleRow[]): CycleTotals {
    const done = rows.filter((r) => r.status === 'done' && r.timingUsd !== null && r.splitVsLumpUsd !== null);
    const cycles = new Set(done.map((r) => `${r.account}:${r.key}`)).size;
    const timingUsd = done.reduce((s, r) => s + r.timingUsd!, 0);
    const splitVsLumpUsd = done.reduce((s, r) => s + r.splitVsLumpUsd!, 0);
    return {
        cycles, timingUsd, splitVsLumpUsd,
        // Fees cover the same finished rows as timing/split (L6-14): running/incomplete rows are not in the
        // totals scope, so no caller needs a scopeCycles-style override to agree with the table.
        feesCents: done.reduce((s, r) => s + r.feesCents, 0),
        meanTimingUsd: cycles ? timingUsd / cycles : null,
        meanSplitVsLumpUsd: cycles ? splitVsLumpUsd / cycles : null,
    };
}

export type ProtocolCycleSamples = {
    timingPct: number[]; splitVsLumpPct: number[]; cycles: number; zeroBuyCycles: number; offPlanFills: number;
    /** Finished cycles with buys that cannot be measured (missing bars, unusable average): labelled, never
     *  zero-filled and never silently dropped (B-2). A cycle where one symbol is incomplete is incomplete
     *  as a whole — the measurable symbol does not stand in for the cycle. */
    incompleteCycles: number; incompleteKeys: string[];
    /** Cycles left out as unverified (excludedKeys) inside the measured range. */
    excludedCycles: number;
};

export type ProtocolCycleOptions = {
    /** Cycle keys with plan evidence (a confirmed month amount, a marked order, or a plan fill). A zero-buy
     *  cycle before the first buy or after buying stops occupies the denominator only when the plan
     *  demonstrably existed that cycle; without evidence it is not invented (B-2, same evidence rule as
     *  the missed-buy denominator D3). Between the first and last bought cycle a zero-buy cycle always
     *  occupies it, as before. */
    evidenceKeys?: ReadonlySet<string>;
    /** Last finished cycle key; evidence after it (a future confirmed month) does not enter yet. */
    throughKey?: string;
};

/**
 * C-06 (protocol measurement v3, completed in v4 / B-2): questions 1-2 take one sample per funding cycle of
 * the plan, however many symbols it bought. Each cycle's percent is recomputed from the combined dollars
 * (Σ timing ÷ Σ B·Q, Σ split-vs-lump ÷ Σ A·Q), never an average of per-symbol percents. Cycles before the
 * plan's first cycle (FIRST_CYCLE) are history, not samples. A finished cycle in which nothing was bought
 * still occupies the denominator with a zero difference — between bought cycles always, and before the
 * first buy / after buying stops only in a cycle plan evidence itself covers (N1: evidence in Dec and a
 * first buy in Mar does not invent Jan/Feb zeros; each evidence cycle counts, the gap does not) — so the
 * denominator cannot shrink by not buying. A cycle with buys that cannot be measured (incomplete bars,
 * avgA unusable, one symbol of several incomplete) is counted and named in incompleteKeys, never
 * zero-filled (money moved; the gap is unknown, not zero) and never silently dropped; its off-plan fills
 * still count in offPlanFills (N3: an unmeasurable cycle must not launder plan deviations out of the Q2
 * gate). Cycles in `excludedKeys` (e.g. unverified weeks) are left out entirely and never counted as
 * zero-buy. Only the plan account's rows count.
 */
export function protocolCycleSamples(rows: readonly CycleRow[], excludedKeys: ReadonlySet<string> = new Set(), options: ProtocolCycleOptions = {}): ProtocolCycleSamples {
    const plan = rows.filter((r) => r.onPlan && r.key >= FIRST_CYCLE);
    const measurable = (r: CycleRow) => r.status === 'done' && r.avgA !== null && r.avgB !== null && r.p1 !== null && r.avgA > 0 && r.avgB > 0
        && r.timingUsd !== null && r.splitVsLumpUsd !== null;
    // A finished cycle is incomplete when any of its rows is: missing bars for one symbol, or a done row
    // whose average cannot be used. Running cycles are not finished and are neither sample nor incomplete.
    const incompleteKeys = [...new Set(plan
        .filter((r) => r.status === 'incomplete' || (r.status === 'done' && !measurable(r)))
        .map((r) => r.key))]
        .filter((k) => !excludedKeys.has(k) && (!options.throughKey || k <= options.throughKey))
        .sort();
    const incomplete = new Set(incompleteKeys);
    const done = plan.filter((r) => measurable(r) && !excludedKeys.has(r.key) && !incomplete.has(r.key));
    const byKey = new Map<string, CycleRow[]>();
    for (const r of done) byKey.set(r.key, [...(byKey.get(r.key) ?? []), r]);
    const evidence = [...(options.evidenceKeys ?? [])]
        .filter((k) => k >= FIRST_CYCLE && !excludedKeys.has(k) && !incomplete.has(k)
            && (!options.throughKey || k <= options.throughKey))
        .sort();
    const timingPct: number[] = [];
    const splitVsLumpPct: number[] = [];
    let zeroBuyCycles = 0;
    let excludedCycles = 0;
    if (byKey.size) {
        const doneKeys = [...byKey.keys()].sort();
        const start = evidence.length && evidence[0] < doneKeys[0] ? evidence[0] : doneKeys[0];
        const end = evidence.length && evidence.at(-1)! > doneKeys.at(-1)! ? evidence.at(-1)! : doneKeys.at(-1)!;
        const seen = new Set(plan.map((r) => r.key));
        const evidenceSet = new Set(evidence);
        let [y, m] = start.split('-').map(Number);
        for (;;) {
            const key = `${y}-${pad(m)}`;
            const group = byKey.get(key);
            if (group) {
                const baseB = group.reduce((s, r) => s + r.avgB! * r.qty, 0);
                const baseA = group.reduce((s, r) => s + r.avgA! * r.qty, 0);
                timingPct.push(baseB > 0 ? (group.reduce((s, r) => s + r.timingUsd!, 0) / baseB) * 100 : 0);
                splitVsLumpPct.push(baseA > 0 ? (group.reduce((s, r) => s + r.splitVsLumpUsd!, 0) / baseA) * 100 : 0);
            } else if (excludedKeys.has(key)) {
                excludedCycles++;
            } else if (incomplete.has(key)) {
                // labelled above; no sample, no zero
            } else if (!seen.has(key)
                && ((key >= doneKeys[0] && key <= doneKeys.at(-1)!) || evidenceSet.has(key))) {
                // N1: outside the bought range only an evidence cycle itself is a zero; the no-evidence
                // months between an evidence endpoint and the bought range are skipped, not invented.
                zeroBuyCycles++;
                timingPct.push(0);
                splitVsLumpPct.push(0);
            }
            if (key >= end) break;
            [y, m] = shiftMonth(y, m, 1);
        }
    } else {
        // No measurable bought cycle yet: evidence zero-buy cycles are labelled, but zeros alone are not
        // samples — with no buy there is no timing comparison to make.
        const seen = new Set(plan.map((r) => r.key));
        zeroBuyCycles = evidence.filter((k) => !seen.has(k)).length;
    }
    return {
        timingPct, splitVsLumpPct, cycles: timingPct.length, zeroBuyCycles,
        // N3: incomplete cycles are out of the samples but their off-plan fills still happened.
        offPlanFills: done.reduce((s, r) => s + r.offPlan, 0)
            + plan.filter((r) => incomplete.has(r.key)).reduce((s, r) => s + r.offPlan, 0),
        incompleteCycles: incompleteKeys.length, incompleteKeys, excludedCycles,
    };
}

export type WindowTotals = { markupWindow: number | null; from: string; to: string; totals: CycleTotals };

/** R55: the same totals per markup window (cycles before and after the change are never mixed), oldest first. A cycle
 *  that straddles the change is its own group (markupWindow null). */
export function cycleTotalsByWindow(rows: readonly CycleRow[]): WindowTotals[] {
    const groups = new Map<string, CycleRow[]>();
    for (const r of rows) {
        const k = String(r.markupWindow);
        const g = groups.get(k);
        if (g) g.push(r); else groups.set(k, [r]);
    }
    return [...groups.values()]
        .map((g) => ({
            markupWindow: g[0].markupWindow,
            from: g.reduce((m, r) => (r.d1 < m ? r.d1 : m), g[0].d1),
            to: g.reduce((m, r) => (r.next > m ? r.next : m), g[0].next),
            totals: cycleTotals(g),
        }))
        .sort((a, b) => a.from.localeCompare(b.from));
}

// ---- R50: idle cash. How long money waits in the account between arriving and being spent ----
//
// Per account, the ledger's cash (Σ of every fill's and cash flow's amount, as on /ledger) at each trading day's close,
// counted from 0 when negative. Calendar days take the latest trading day's close (a weekend carries Friday's).
//   dollar-days      = Σ over the cycle's calendar days of that cash
//   average idle     = dollar-days ÷ calendar days counted
//   wait             = deposits and distributions are lots, spent first in first out by buys; each spent piece waits
//                      from its arrival to the buy, in calendar days, weighted by amount. A piece belongs to the first
//                      cycle that still had a buy date when it arrived (L2-F2): funding money arrives just before d1,
//                      after the previous cycle's last buy, so plain arrival-cycle attribution put the whole wait on
//                      the previous, often buy-less, cycle row. Other outflows (withdrawals, withholding, fees) use up lots without a wait, same-day
//                      lots first (a distribution's withholding); other
//                      inflows (sells, interest) are lots that are never counted.
//   opportunity cost = Σ over the cycle's trading days of the previous close's cash × the basket's after-tax total
//                      return that day: an estimate, as if the money had been invested the day it arrived.
// Whole-share remainders (under one share, kept for the next buy) are idle within the rule and are counted the same.

export type CashEntry = { account: LedgerAccount; date: string; amountCents: number; kind: 'deposit' | 'distribution' | 'buy' | 'reinvestment' | 'other' };

/** The ledger as cash movements: buys, deposits and distributions, and everything else. */
export function cashEntries(entries: readonly AnnualEntry[]): CashEntry[] {
    return entries.map((e) => ({
        account: e.account, date: e.date, amountCents: e.amountCents,
        kind: e.kind === 'fill' ? ((e.qty ?? 0) > 0 && e.amountCents < 0 ? (e.reinvestment ? 'reinvestment' : 'buy') : 'other')
            : e.type === 'deposit' && e.amountCents > 0 ? 'deposit'
                : e.type === 'distribution' && e.amountCents > 0 ? 'distribution' : 'other',
    }));
}

/** Cash at each calendar day's close, [from, to], with non-trading days carrying the last trading day's close. */
export function dailyCash(entries: readonly CashEntry[], from: string, to: string, closed: ReadonlySet<string>): Map<string, number> {
    const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date));
    const out = new Map<string, number>();
    let i = 0;
    let bal = 0;
    while (i < sorted.length && sorted[i].date < from) bal += sorted[i++].amountCents;
    // a non-trading first day: the last close before it
    let shown = bal;
    for (let d = from; d <= to; d = addDays(d, 1)) {
        while (i < sorted.length && sorted[i].date <= d) bal += sorted[i++].amountCents;
        if (isTradingDay(d, closed)) shown = bal;
        out.set(d, Math.max(0, shown));
    }
    return out;
}

export type WaitPiece = { arrived: string; spent: string; amountCents: number; days: number; kind: 'deposit' | 'distribution' };

/** First in, first out: which deposit or distribution each buy spent, and how long it waited. */
export function fifoWaits(entries: readonly CashEntry[]): WaitPiece[] {
    // same day: money in before money out
    const order = (e: CashEntry) => (e.amountCents > 0 ? 0 : 1);
    const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date) || order(a) - order(b));
    const lots: { date: string; left: number; kind: CashEntry['kind'] }[] = [];
    const out: WaitPiece[] = [];
    for (const e of sorted) {
        if (e.amountCents > 0) { lots.push({ date: e.date, left: e.amountCents, kind: e.kind }); continue; }
        let need = -e.amountCents;
        // withholding and fees go with what arrived that day (a distribution's withholding), then oldest first
        const buy = e.kind === 'buy' || e.kind === 'reinvestment';
        if (!buy) {
            for (const lot of lots) {
                if (lot.date !== e.date || need === 0) continue;
                const take = Math.min(lot.left, need);
                lot.left -= take;
                need -= take;
            }
            for (let k = lots.length - 1; k >= 0; k--) if (lots[k].left === 0) lots.splice(k, 1);
        }
        while (need > 0 && lots.length) {
            const dividendIndex = e.kind === 'reinvestment' ? lots.findIndex(lot => lot.kind === 'distribution') : -1;
            const index = Math.max(0, dividendIndex);
            const lot = lots[index];
            const take = Math.min(lot.left, need);
            if (buy && (lot.kind === 'deposit' || lot.kind === 'distribution')) {
                out.push({ arrived: lot.date, spent: e.date, amountCents: take, days: daysBetween(lot.date, e.date), kind: lot.kind });
            }
            lot.left -= take;
            need -= take;
            if (lot.left === 0) lots.splice(index, 1);
        }
    }
    return out;
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Σ cash at the previous close (cents) × that day's return, in dollars. `returns`: trading day → after-tax daily return. */
export function opportunityCost(cash: ReadonlyMap<string, number>, tradingDays: readonly string[], returns: ReadonlyMap<string, number>, before: (d: string) => number): number | null {
    let sum = 0;
    let any = false;
    for (const d of tradingDays) {
        const r = returns.get(d);
        if (r === undefined) continue;
        any = true;
        sum += (before(d) / 100) * r;
    }
    return any ? sum : null;
}

export type IdleRow = {
    key: string;
    d1: string;
    next: string;
    account: LedgerAccount;
    status: 'done' | 'running';
    days: number;                    // calendar days counted
    dollarDaysCents: number;         // cent-days
    avgIdleCents: number;
    waitDays: number | null;         // amount-weighted, over the lots that arrived for this cycle and are spent
    waitAmountCents: number;
    opportunityUsd: number | null;
};

/**
 * Idle cash per cycle and account, from the account's first ledger entry to `today`, newest first. `returns`: the
 * basket's after-tax daily return by trading day (missing days add nothing).
 */
export function idleCash(entries: readonly CashEntry[], schedule: PlanSchedule, today: string, returns: ReadonlyMap<string, number>): IdleRow[] {
    const rows: IdleRow[] = [];
    const accounts = [...new Set(entries.map((e) => e.account))].sort();
    for (const account of accounts) {
        const mine = entries.filter((e) => e.account === account);
        const first = mine.reduce((m, e) => (e.date < m ? e.date : m), today);
        if (first > today) continue;
        const startCycle = cycleOf(first, schedule);
        const cash = dailyCash(mine, startCycle.d1, today, schedule.closed);
        const pieces = fifoWaits(mine);
        // L2-F2: attribute each piece to the first cycle with a buy date on/after its arrival.
        const pieceCycle = new Map<WaitPiece, string>();
        for (const piece of pieces) {
            const arrived = cycleOf(piece.arrived, schedule);
            const lastBuy = buyDates(arrived.year, arrived.month, schedule.closed, schedule.funding).at(-1);
            pieceCycle.set(piece, lastBuy && piece.arrived > lastBuy ? cycleOf(arrived.next, schedule).key : arrived.key);
        }
        // the cash at the close before a trading day
        const prevClose = (d: string) => {
            let p = addDays(d, -1);
            while (p >= startCycle.d1 && !isTradingDay(p, schedule.closed)) p = addDays(p, -1);
            return cash.get(p) ?? 0;
        };
        for (let c = startCycle; c.d1 <= today; ) {
            const end = c.next <= today ? addDays(c.next, -1) : today;
            let dollarDays = 0;
            let days = 0;
            for (let d = c.d1; d <= end; d = addDays(d, 1)) { dollarDays += cash.get(d) ?? 0; days++; }
            const tdays = cycleTradingDays({ d1: c.d1, next: addDays(end, 1) }, schedule.closed);
            const mineWaits = pieces.filter((p) => pieceCycle.get(p) === c.key);
            const waitAmount = mineWaits.reduce((s, p) => s + p.amountCents, 0);
            rows.push({
                key: c.key, d1: c.d1, next: c.next, account, status: today < c.next ? 'running' : 'done',
                days, dollarDaysCents: dollarDays, avgIdleCents: days ? dollarDays / days : 0,
                waitDays: waitAmount ? mineWaits.reduce((s, p) => s + p.amountCents * p.days, 0) / waitAmount : null,
                waitAmountCents: waitAmount,
                opportunityUsd: opportunityCost(cash, tdays, returns, prevClose),
            });
            // The cycles tile the calendar, so the next one starts later; stop rather than loop if a schedule ever breaks that
            const following = cycleOf(c.next, schedule);
            if (following.d1 <= c.d1) break;
            c = following;
        }
    }
    return rows.sort((a, b) => b.key.localeCompare(a.key) || a.account.localeCompare(b.account));
}

export type IdleTotals = { cycles: number; avgIdleCents: number | null; waitDays: number | null; opportunityUsd: number };

/** Over the finished cycles: dollar-days ÷ days, the amount-weighted wait, and the summed estimate. */
export function idleTotals(rows: readonly IdleRow[]): IdleTotals {
    const done = rows.filter((r) => r.status === 'done');
    const days = done.reduce((s, r) => s + r.days, 0);
    const waitAmount = done.reduce((s, r) => s + r.waitAmountCents, 0);
    return {
        cycles: done.length,
        avgIdleCents: days ? done.reduce((s, r) => s + r.dollarDaysCents, 0) / days : null,
        waitDays: waitAmount ? done.reduce((s, r) => s + (r.waitDays ?? 0) * r.waitAmountCents, 0) / waitAmount : null,
        opportunityUsd: done.reduce((s, r) => s + (r.opportunityUsd ?? 0), 0),
    };
}
