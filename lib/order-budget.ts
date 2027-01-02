// The confirmed ETF budget belongs to a funding cycle, not to a symbol or the whole account.
// Work exclusively in cents. Reprice outstanding slots, never change past dates or the original
// monthlyPlan used by historical comparisons.
import { boundaryOf, isMerged, withMerges, type BoundaryChoices } from '@/lib/boundary';
import { buyWeekEnd } from '@/lib/calendar/month';
import { amountFromCash, monthlyPlan } from '@/lib/order-calc';
import type { Cycle, FundingSchedule } from '@/lib/nyse-calendar';
import type { ReinvestmentMode } from '@/lib/ledger/reinvestment';
import { rolloverMode, validReserve, type OpeningCash, type RolloverMode } from '@/lib/ledger/rollover';
import type { ImportState } from '@/lib/order-guard';

export type BudgetActivity = {
    asOf: string;
    from: string;
    buys: { date: string; symbol: string; spent: number; linkedDate?: string }[];
    reinvestments?: { date: string; spent: number }[];
    dividendCredits?: { date: string; amount: number }[];
    placed: { date: string; symbol: string; carry: number; ladder: boolean }[];
};

export type BudgetLedger = {
    failed?: boolean;
    cashCents: number | null;
    importState: ImportState;
    activity?: BudgetActivity;
    reinvestmentMode?: ReinvestmentMode;
    rolloverMode?: RolloverMode;
    cashReserveCents?: number;
    opening?: OpeningCash;
    /** Remaining amounts of explicitly saved order tickets, keyed by buy day, including still-open GTC legs. */
    reservations?: Record<string, number>;
    /** Posted-but-unlinked candidate amounts per buy day, capped at that day's hold (L3-6 interval). */
    unlinkedCents?: Record<string, number>;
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
function dividendBalance(activity: BudgetActivity, from: string, through: string) {
    const inCycle = (date: string) => date >= from && date <= through && date <= activity.asOf;
    const credits = (activity.dividendCredits ?? []).filter(c => inCycle(c.date)).reduce((sum, c) => sum + c.amount, 0);
    const spent = (activity.reinvestments ?? []).filter(c => inCycle(c.date)).reduce((sum, c) => sum + c.spent, 0);
    const net = credits - spent;
    return Number.isSafeInteger(net) ? net : 0;
}

export function dividendCredit(activity: BudgetActivity, from: string, through: string) {
    return Math.max(0, dividendBalance(activity, from, through));
}

// A missing fill is not evidence that the money is free. Only release that budget when
// the user has reconciled the broker's open orders and fills on this card.
function allocate(key: string, dates: string[], target: string, input: Inputs, incoming = 0) {
    const { cap, ledger, verified } = input;
    const monthly = input.monthly(key);
    const plan = monthlyPlan(monthly, dates, cap);
    const slots = Object.values(plan);
    const activity = ledger?.activity;
    // Today's slot is settled or occupied once an order is placed or a fill has
    // posted today: it counts as spent and leaves the future split, exactly as
    // it will tomorrow. Before that, today keeps its share (never just widen
    // the spent window to <= target while still splitting over today). A buy
    // anywhere in the target week (an old GTC leg filling on Wednesday) also
    // spends this slot and blocks a second order, without claiming the user
    // placed a new one this week (the guide separates the two, C-04).
    // A merged boundary order filling later this week belongs to the next
    // cycle's first slot (its placed mark carries the merge), not to this
    // slot: it must not settle the previous cycle's last slot or its carry.
    // The merged order's fill may land days after d1 (a GTC leg filling
    // Wednesday): it still belongs to the next cycle, not to this slot, as
    // long as it is the marked symbol on/after the mark (B-9). A different
    // symbol filling that week is not the merged order and spends the week.
    const mergedFill = (b: { date: string; symbol: string }) => b.date > target &&
        !!activity?.placed.some(p => p.carry > 0 && p.date > target && b.date >= p.date && p.symbol === b.symbol);
    const done = !!activity && (activity.placed.some(p => p.date === target) ||
        activity.buys.some(b => b.date >= target && b.date < buyWeekEnd(target) && b.date <= activity.asOf && !mergedFill(b)));
    const remaining = slots.filter(b => done ? b.date > target : b.date >= target);
    const empty = { plan, rollover: 0, mergedFromOpening: 0, spent: 0, dividendCredit: 0, dividendReserve: 0, held: 0, available: monthly, availableMax: monthly, unlinked: 0, remaining: remaining.length,
        rolling: false, pending: false, done, missing: false };
    if (!activity || !monthly || dates[0] < activity.from || (!remaining.length && !done)) return empty;

    const buys = activity.buys.filter(b => b.date >= dates[0] && b.date < buyWeekEnd(target) && b.date <= activity.asOf && !mergedFill(b));
    const marks = activity.placed.filter(p => p.date >= dates[0] && p.date < target);
    let spent = buys.reduce((s, b) => s + b.spent, 0);
    let mergedFromOpening = incoming;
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
        if (i === 0 && mark?.carry) {
            const applied = Math.min(mark.carry, paid);
            spent -= applied;
            mergedFromOpening += applied;
        }
        if (mark && ledger.reservations?.[date] !== undefined) {
            covered.add(date);
            continue;
        }
        if (mark && (!paid || mark.ladder)) pending = true;
        if (!paid && plan[date]) held += plan[date].amount;
    }
    // An edited closure or a change of symbol can remove an earlier slot from today's plan.
    if (marks.some(p => !covered.has(p.date)) || (input.ladder && buys.length > 0)) pending = true;
    // Mirror the earlier-slot rules for an order placed today, so the settled
    // view does not jump when the target rolls to the next buy day: a recorded
    // carry is credited against today's matched debit, and a mark with no
    // ticket reservation and no fill yet holds its slot until reconciled.
    // A ticket reservation for today is deducted below instead.
    const todayMark = target >= dates[0] ? activity.placed.find(p => p.date === target) : undefined;
    // The merged order's GTC leg may fill later in the buy week (B-9): the
    // carry credits against that fill too, not only a same-day one.
    const paidWeek = buys.filter(b => b.date >= target && b.date < buyWeekEnd(target) &&
        (!todayMark || b.symbol === todayMark.symbol)).reduce((s, b) => s + b.spent, 0);
    if (dates[0] === target && todayMark?.carry) {
        const applied = Math.min(todayMark.carry, paidWeek);
        spent -= applied;
        mergedFromOpening += applied;
    }
    // N5: pending/held release only on evidence this mark filled — a
    // same-day fill, or a later fill the user linked to this ticket. An
    // unlinked same-week buy (an extra purchase, an old GTC leg) spends the
    // week but does not prove the marked order is done.
    const paidToday = buys.filter(b => (b.date === target || b.linkedDate === target) &&
        (!todayMark || b.symbol === todayMark.symbol)).reduce((s, b) => s + b.spent, 0);
    if (todayMark && ledger.reservations?.[target] === undefined) {
        if (!paidToday || todayMark.ladder) pending = true;
        if (!paidToday && plan[target]) held += plan[target].amount;
    }
    const rolling = ledger.cashCents !== null && ledger.importState.state === 'ok';
    const missing = held > 0;
    if (verified || !rolling) held = 0;
    const rawDividends = rolling ? dividendBalance(activity, dates[0], target) : 0;
    const netDividends = Math.max(0, rawDividends);
    const credit = ledger.reinvestmentMode === 'dca' ? netDividends : 0;
    // A boundary merge and a general rollover can draw on the same opening
    // dollars. Deduct the planned (later, matched) merge exactly once.
    // Opening dividends already spent this cycle (a DRIP debit or late
    // withholding landing after the boundary, C-01) must not roll over as
    // well: net the in-cycle shortfall against them, once.
    const mode = rolloverMode(ledger.rolloverMode);
    const opening = rolling && mode !== 'off' && ledger.opening?.start === dates[0] ? ledger.opening : null;
    const extra = opening && mode === 'all' ? opening.other + (ledger.reinvestmentMode === 'drip' ? 0
        : Math.max(0, opening.dividends + Math.min(0, rawDividends))) : 0;
    const rollover = opening ? Math.max(0, opening.principal + extra - mergedFromOpening) : 0;
    const dividendReserve = ledger.reinvestmentMode === 'drip'
        ? Math.max(0, netDividends - Math.max(0, spent - monthly - rollover)) : 0;
    // Today's own reservation only leaves the future pool once today is
    // settled/occupied; before that it is this order's money, not a deduction.
    const heldInCycle = Object.entries(ledger.reservations ?? {}).reduce((n, [date, hold]) =>
        date >= dates[0] && (date < target || (done && date === target)) ? n + hold : n, 0);
    // L3-6: a posted-but-unlinked fill is already in spent while its hold
    // still stands (importing never releases a reservation; linking does).
    // The amount stays conservative, but the releasable part is reported so
    // the card can show the interval instead of a false-precision figure.
    const unlinked = Object.entries(ledger.reservations ?? {}).reduce((n, [date, hold]) =>
        date >= dates[0] && (date < target || (done && date === target))
            ? n + Math.min(hold, Math.max(0, ledger.unlinkedCents?.[date] ?? 0)) : n, 0);
    const principal = monthly + credit + rollover - spent - heldInCycle;
    // A missing debit can affect both the cycle and the account. Reserve it once against
    // the smaller pool. Otherwise an incomplete ledger could use the same cash twice.
    const availableFor = (release: number) => Math.max(0,
        (rolling ? Math.min(principal + release, ledger.cashCents! + release - dividendReserve) : principal + release) - held);
    const available = availableFor(0);
    const availableMax = availableFor(unlinked);
    // Unknown cash keeps the old, fixed schedule. Never increase the plan from an absent import.
    if (rolling) {
        const share = amountFromCash(available, remaining.length);
        for (const [i, buy] of remaining.entries()) {
            buy.amount = i === remaining.length - 1 ? available - i * share : share;
        }
    } else if (!done && plan[target]) {
        plan[target].amount = Math.min(plan[target].amount, available);
    }
    return { plan, rollover, mergedFromOpening, spent, dividendCredit: credit, dividendReserve, held, available, availableMax, unlinked, remaining: remaining.length, rolling, pending, done, missing };
}

/**
 * What a cycle slot cell shows (L2-F3): a future slot's allocation is information, not an actionable order, so
 * the copy/mark gate and an unverified pending state do not blank it — on the settled buy day the remaining
 * slots still read e.g. $213.25. Today's slot keeps the gate suppression; past slots show their fill instead.
 */
export function slotDisplayCents(input: {
    date: string; today: string; placed: boolean; planAmount: number | null;
    unavailable: boolean; invalid: boolean; pending: boolean; verified: boolean; gateBlocked: boolean;
}): number | null {
    if (input.planAmount === null || input.unavailable || input.date < input.today) return null;
    if (input.date > input.today) return input.planAmount;
    return !input.placed && !input.gateBlocked && !input.invalid && !(input.pending && !input.verified)
        ? input.planAmount : null;
}

/** Same projection for /plan, its calendar and the dashboard. The last buy of a merged cycle
 * is allocated separately, then carried to d1 exactly once. */
export function orderBudget(input: Inputs) {
    const { cycle, closed, funding, choices, override } = input;
    const { next, key, dates } = cycle;
    const incoming = next === dates[0] && Object.values(choices).includes('merge')
        ? boundaryOf(next, closed, funding) : null;
    const source = incoming?.d1 === next && isMerged(incoming, choices) ? incoming : null;
    const ledger = input.ledger;
    const enabled = rolloverMode(ledger?.rolloverMode) !== 'off';
    const opening = ledger?.opening?.start === dates[0] ? ledger.opening : undefined;
    const reserve = enabled ? ledger?.cashReserveCents ?? 0 : 0;
    const unavailable = !!ledger?.failed || enabled && (!opening || opening.start !== dates[0] || !ledger?.activity ||
        ledger.activity.from > dates[0] || ledger.cashCents == null || ledger.importState.state !== 'ok' ||
        !validReserve(reserve) || ![opening.principal, opening.dividends, opening.other, opening.principal + opening.dividends + opening.other]
            .every(n => Number.isSafeInteger(n) && n >= 0));
    // Protect the user reserve and pending broker DRIP across both legs of a merge.
    // A broker may post a dividend before d1 and the corresponding DRIP after d1.
    // Release only what has already reduced the cash balance.
    const priorDrip = opening && ledger?.reinvestmentMode === 'drip' && ledger.activity
        ? Math.max(0, opening.dividends + Math.min(0, dividendBalance(ledger.activity, dates[0], next))) : 0;
    const reservedOrders = Object.entries(ledger?.reservations ?? {}).reduce((n, [date, hold]) => date !== next ? n + hold : n, 0);
    const pool = ledger?.cashCents != null && (enabled || priorDrip > 0 || reservedOrders > 0)
        ? { ...ledger, cashCents: Math.max(0, ledger.cashCents - reserve - priorDrip - reservedOrders) } : ledger;
    // A carry cannot spend a dividend just paid on d1. The current leg
    // computes its own reserve on the balance left after the capped carry.
    const newDrip = pool?.reinvestmentMode === 'drip' && pool.activity
        ? dividendCredit(pool.activity, dates[0], next) : 0;
    const oldPool = pool?.reinvestmentMode === 'drip' && pool.cashCents != null
        ? { ...pool, cashCents: Math.max(0, pool.cashCents - newDrip),
            reinvestmentMode: opening ? 'cash' as const : pool.reinvestmentMode } : pool;
    const previous = source ? allocate(source.lastCycle.key, source.lastCycle.dates, source.last, { ...input, ledger: oldPool }) : null;
    if (source && previous?.done && previous.plan[source.last]) previous.plan[source.last].amount = 0;
    const carry = source && previous ? previous.plan[source.last]?.amount ?? 0 : 0;
    // The previous and new cycles draw from one account. Only split the cash left
    // after reserving the merged amount for the previous cycle.
    const current = allocate(key, dates, next, { ...input, ledger: carry && pool?.cashCents != null
        ? { ...pool, cashCents: pool.cashCents - carry } : pool }, carry);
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
    // A previous-cycle order that has no matching fill may still consume cash.
    // Confirmation is local to this quote, never a change to the ledger.
    const activity = ledger?.activity;
    const unresolved = enabled && activity?.placed.some(mark => mark.date < dates[0] && ledger?.reservations?.[mark.date] === undefined &&
        (mark.ladder || !activity.buys.some(b => b.symbol === mark.symbol && b.date >= mark.date &&
            b.date < dates[0] && b.date < buyWeekEnd(mark.date) && b.date <= activity.asOf)));
    const pending = !!unresolved || current.pending || !!previous?.pending || (!!previous?.missing && previous.rolling);
    const blocked = (reservedOrders > 0 && ledger?.cashCents == null) || unavailable || current.done || invalid || (pending && !input.verified) ||
        input.ledger?.importState.state === 'stale' || (!!input.ledger && !input.monthly(key));
    const amount = blocked ? 0 : manual ?? me?.amount ?? 0;
    return { ...current, unavailable, reservedOrders, reserve, priorDrip, plan, planFor, basePlanFor, carry, pending, invalid, amount };
}
