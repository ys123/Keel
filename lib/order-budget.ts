// The confirmed ETF budget belongs to a funding cycle, not to a symbol or the whole account.
// Work exclusively in cents. Reprice outstanding slots, never change past dates or the original
// monthlyPlan used by historical comparisons.
import { boundaryOf, isMerged, withMerges, type BoundaryChoices } from '@/lib/boundary';
import { buyWeekEnd } from '@/lib/calendar/month';
import { amountFromCash, monthlyPlan } from '@/lib/order-calc';
import type { Cycle, FundingSchedule } from '@/lib/nyse-calendar';
import type { ReinvestmentMode } from '@/lib/ledger/reinvestment';
import type { ImportState } from '@/lib/order-guard';

export type BudgetActivity = {
    asOf: string;
    from: string;
    buys: { date: string; symbol: string; spent: number }[];
    reinvestments?: { date: string; spent: number }[];
    dividendCredits?: { date: string; amount: number }[];
    placed: { date: string; symbol: string; carry: number; ladder: boolean }[];
};

export type BudgetLedger = {
    cashCents: number | null;
    importState: ImportState;
    activity?: BudgetActivity;
    reinvestmentMode?: ReinvestmentMode;
};

type Inputs = {
    cycle: Cycle;
    monthly: (key: string) => number;
    override: (date: string) => number | null;
    cap: number;
    closed: ReadonlySet<string>;
    funding: FundingSchedule;
    choices: BoundaryChoices;
    ledger?: BudgetLedger | null;
    ladder: boolean;
    verified?: boolean;
};

// Only credit actual cash in the same funding cycle (future or unposted dividends are not spendable).
// DRIP uses its own cash and never consumes a planned buy or principal slot. Cash withdrawals/unknown debits
// are included as negative credits by the server. Prior-cycle dividend balances need explicit allocation.
export function dividendCredit(activity: BudgetActivity, from: string, through: string) {
    const inCycle = (date: string) => date >= from && date <= through && date <= activity.asOf;
    const credits = (activity.dividendCredits ?? []).filter(c => inCycle(c.date)).reduce((sum, c) => sum + c.amount, 0);
    const spent = (activity.reinvestments ?? []).filter(c => inCycle(c.date)).reduce((sum, c) => sum + c.spent, 0);
    const net = credits - spent;
    return Number.isSafeInteger(net) ? Math.max(0, net) : 0;
}

// A missing fill is not evidence that the money is free. Only release that budget when
// the user has reconciled the broker's open orders and fills on this card.
function allocate(key: string, dates: string[], target: string, input: Inputs) {
    const { cap, ledger, verified } = input;
    const monthly = input.monthly(key);
    const plan = monthlyPlan(monthly, dates, cap);
    const slots = Object.values(plan);
    const remaining = slots.filter(b => b.date >= target);
    const activity = ledger?.activity;
    const empty = { plan, spent: 0, dividendCredit: 0, dividendReserve: 0, held: 0, available: monthly, remaining: remaining.length,
        rolling: false, pending: false, done: false, missing: false };
    if (!activity || !monthly || !remaining.length || dates[0] < activity.from) return empty;

    const buys = activity.buys.filter(b => b.date >= dates[0] && b.date < target && b.date <= activity.asOf);
    const marks = activity.placed.filter(p => p.date >= dates[0] && p.date < target);
    let spent = buys.reduce((s, b) => s + b.spent, 0);
    let held = 0;
    let pending = false;
    const covered = new Set<string>();
    for (const [i, date] of dates.entries()) {
        if (date >= target) break;
        const weekEnd = buyWeekEnd(date);
        const end = dates[i + 1] < weekEnd ? dates[i + 1] : weekEnd;
        const mark = marks.find(p => p.date === date);
        const paid = buys.filter(b => b.date >= date && b.date < end && (!mark || b.symbol === mark.symbol))
            .reduce((s, b) => s + b.spent, 0);
        if (paid) covered.add(date);
        // Only a recorded merged order may credit old-cycle principal. Never infer it from
        // today's price or credit more than the actual matched debit on the new first buy.
        if (i === 0 && mark?.carry) spent -= Math.min(mark.carry, paid);
        if (mark && (!paid || mark.ladder)) pending = true;
        if (!paid && plan[date]) held += plan[date].amount;
    }
    // An edited closure or a change of symbol can remove an earlier slot from today's plan.
    if (marks.some(p => !covered.has(p.date)) || (input.ladder && buys.length > 0)) pending = true;
    const done = activity.placed.some(p => p.date === target) ||
        activity.buys.some(b => b.date === target && b.date <= activity.asOf);
    const rolling = ledger.cashCents !== null && ledger.importState.state === 'ok';
    const missing = held > 0;
    if (verified || !rolling) held = 0;
    const netDividends = rolling ? dividendCredit(activity, dates[0], target) : 0;
    const credit = ledger.reinvestmentMode === 'dca' ? netDividends : 0;
    const dividendReserve = ledger.reinvestmentMode === 'drip' ? Math.max(0, netDividends - Math.max(0, spent - monthly)) : 0;
    const principal = monthly + credit - spent;
    // A missing debit can affect both the cycle and the account. Reserve it once against
    // the smaller pool. Otherwise an incomplete ledger could use the same cash twice.
    const available = Math.max(0, (rolling ? Math.min(principal, ledger.cashCents! - dividendReserve) : principal) - held);
    // Unknown cash keeps the old, fixed schedule. Never increase the plan from an absent import.
    if (rolling) {
        const share = amountFromCash(available, remaining.length);
        for (const [i, buy] of remaining.entries()) {
            buy.amount = i === remaining.length - 1 ? available - i * share : share;
        }
    } else if (plan[target]) {
        plan[target].amount = Math.min(plan[target].amount, available);
    }
    return { plan, spent, dividendCredit: credit, dividendReserve, held, available, remaining: remaining.length, rolling, pending, done, missing };
}

/** Same projection for /plan, its calendar and the dashboard. The last buy of a merged cycle
 * is allocated separately, then carried to d1 exactly once. */
export function orderBudget(input: Inputs) {
    const { cycle, closed, funding, choices, override } = input;
    const { next, key, dates } = cycle;
    const incoming = next === dates[0] && Object.values(choices).includes('merge')
        ? boundaryOf(next, closed, funding) : null;
    const source = incoming?.d1 === next && isMerged(incoming, choices) ? incoming : null;
    const previous = source ? allocate(source.lastCycle.key, source.lastCycle.dates, source.last, input) : null;
    if (source && previous?.done && previous.plan[source.last]) previous.plan[source.last].amount = 0;
    const carry = source && previous ? previous.plan[source.last]?.amount ?? 0 : 0;
    // The previous and new cycles draw from one account. Only split the cash left
    // after reserving the merged amount for the previous cycle.
    const ledger = input.ledger;
    const current = allocate(key, dates, next, carry && ledger?.cashCents != null
        ? { ...input, ledger: { ...ledger, cashCents: ledger.cashCents - carry } } : input);
    const basePlanFor = (k: string, ds: string[]) => {
        if (k === key) return current.plan;
        if (previous && k === source?.lastCycle.key) return previous.plan;
        return monthlyPlan(input.monthly(k), ds, input.cap);
    };
    const planFor = withMerges(basePlanFor, closed, funding, choices);
    const plan = planFor(key, dates);
    const me = plan[next];
    const manual = override(next);
    const invalid = manual !== null && (manual <= 0 || (input.monthly(key) > 0 &&
        (!me || me.index !== me.count || manual > current.available + carry)));
    const pending = current.pending || !!previous?.pending || (!!previous?.missing && previous.rolling);
    const blocked = current.done || invalid || (pending && !input.verified) ||
        input.ledger?.importState.state === 'stale' || (!!input.ledger && !input.monthly(key));
    const amount = blocked ? 0 : manual ?? me?.amount ?? 0;
    return { ...current, plan, planFor, basePlanFor, carry, pending, invalid, amount };
}
