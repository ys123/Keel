// Boundary weeks (R17, user decision 2026-12-05). When a cycle's last buy and the next cycle's d1 fall in the same
// Monday–Friday week, the user may choose, by hand, to place one order on d1 for both amounts instead of two. The
// default is two orders ("split"). Merging only goes forward to d1: before d1 the next cycle's money has not arrived.
//
// This is the user's own choice, not a timing rule: nothing here reads prices, returns or indicators, and nothing
// suggests or defaults to "merge". The review page compares the choices afterwards (lib/ledger/boundary-audit.ts).
// Pure functions; the choice is stored by lib/actions/boundary.actions.ts.

import { addDays, boundaryWeek, buyDates, currentCycle, cycleOfDate, shiftMonth, type Cycle, type FundingSchedule } from '@/lib/nyse-calendar';
import { marketOpenInstant } from '@/lib/order-settings';
import type { PlannedBuy } from '@/lib/order-calc';
import { ticketStatus, type Execution, type Ticket } from '@/lib/order-ticket';

export const BOUNDARY_CHOICES = ['split', 'merge'] as const;
export type BoundaryChoice = (typeof BOUNDARY_CHOICES)[number];
/** Stored choices, keyed by the boundary week's last buy date. A week not in here is "split". */
export type BoundaryChoices = Readonly<Record<string, BoundaryChoice>>;

type CycleRef = { key: string; year: number; month: number; dates: string[] };
export type Boundary = { last: string; d1: string; lastCycle: CycleRef; d1Cycle: CycleRef };

const key = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;
const ref = (y: number, m: number, closed: ReadonlySet<string>, funding: FundingSchedule): CycleRef => ({ key: key(y, m), year: y, month: m, dates: buyDates(y, m, closed, funding) });

/** The boundary week a buy date belongs to (as the last buy of its cycle or as the next cycle's d1), else null. */
export function boundaryOf(date: string, closed: ReadonlySet<string>, funding: FundingSchedule): Boundary | null {
    const c = cycleOfDate(date, closed, funding);
    if (!c) return null;
    if (date === c.dates.at(-1)) {
        const [ny, nm] = shiftMonth(c.year, c.month, 1);
        const next = ref(ny, nm, closed, funding);
        const w = boundaryWeek(c.dates, next.dates[0]);
        if (w) return { ...w, lastCycle: { key: c.key, year: c.year, month: c.month, dates: c.dates }, d1Cycle: next };
    }
    if (date === c.dates[0]) {
        const [py, pm] = shiftMonth(c.year, c.month, -1);
        const prev = ref(py, pm, closed, funding);
        const w = boundaryWeek(prev.dates, date);
        if (w) return { ...w, lastCycle: prev, d1Cycle: { key: c.key, year: c.year, month: c.month, dates: c.dates } };
    }
    return null;
}

/** Every boundary week whose d1 is on or before `until`, from the first cycle on. */
export function boundaryWeeks(planDates: readonly string[], closed: ReadonlySet<string>, funding: FundingSchedule, until: string): Boundary[] {
    const out: Boundary[] = [];
    for (const d of planDates) {
        if (d > until) break;
        const b = boundaryOf(d, closed, funding);
        if (b && b.d1 === d) out.push(b);
    }
    return out;
}

/** Choices can change until the New York open on the last buy date; after that they are locked. */
export const boundaryLocked = (last: string, now: Date) => now.getTime() >= marketOpenInstant(last).at.getTime();

export const isMerged = (b: Boundary | null, choices: BoundaryChoices) => !!b && choices[b.last] === 'merge';

/** A planned buy with its boundary role: `into` = merged into that d1 (no order that day); `from` = carries that date's amount. */
export type BoundaryBuy = PlannedBuy & { into?: string; from?: string };

/**
 * The monthly plan with the merges applied (B45): a merged last buy keeps its place but orders nothing (amount 0,
 * `into` = d1), and d1's amount is its own plus the last buy's. Unmerged weeks are left exactly as `planFor` made them.
 */
export function withMerges(
    planFor: (key: string, dates: string[]) => Record<string, PlannedBuy>,
    closed: ReadonlySet<string>,
    funding: FundingSchedule,
    choices: BoundaryChoices,
): (key: string, dates: string[]) => Record<string, BoundaryBuy> {
    // Nothing merged (the default): the plan as it was, without the calendar work below
    if (!Object.values(choices).includes('merge')) return planFor;
    // The month calendar asks for the same cycle once per day cell: work it out once per cycle
    const memo = new Map<string, Record<string, BoundaryBuy>>();
    return (k, dates) => {
        const id = `${k}:${dates.join(',')}`;
        const hit = memo.get(id);
        if (hit) return hit;
        const plan: Record<string, BoundaryBuy> = { ...planFor(k, dates) };
        const last = dates.at(-1);
        const out = last ? boundaryOf(last, closed, funding) : null;
        if (out && out.last === last && isMerged(out, choices) && plan[last]) plan[last] = { ...plan[last], amount: 0, into: out.d1 };
        const d1 = dates[0];
        const inn = d1 ? boundaryOf(d1, closed, funding) : null;
        if (inn && inn.d1 === d1 && isMerged(inn, choices) && plan[d1]) {
            const carried = planFor(inn.lastCycle.key, inn.lastCycle.dates)[inn.last];
            if (carried) plan[d1] = { ...plan[d1], amount: plan[d1].amount + carried.amount, from: inn.last };
        }
        memo.set(id, plan);
        return plan;
    };
}

/**
 * The cycle the order card shows on `today`: the usual current cycle, except that when its next buy is a merged last
 * buy, the card moves on to the next cycle, whose next buy is d1 (where the merged order goes).
 */
export function orderCycle(today: string, closed: ReadonlySet<string>, funding: FundingSchedule, choices: BoundaryChoices): Cycle | null {
    const cyc = currentCycle(today, closed, funding);
    if (!cyc) return null;
    const b = boundaryOf(cyc.next, closed, funding);
    if (b && b.last === cyc.next && isMerged(b, choices)) return currentCycle(addDays(b.last, 1), closed, funding);
    return cyc;
}

/** The boundary week's last buy once it has executed (G6 C3): the budget frozen at marking time (265),
 *  what was actually paid (245) and what is still held — never today's recomputed split. */
export function boundaryLastState(input: {
    choice: BoundaryChoice;
    ticket?: Ticket;
    executions: readonly Execution[];
    activityPaidCents: number;
}): { executed: boolean; frozenBudgetCents: number | null; paidCents: number; heldCents: number; reservedCents: number } {
    const status = input.ticket ? ticketStatus(input.ticket, [...input.executions]) : null;
    return {
        executed: input.choice === 'split' && (!!input.ticket || input.activityPaidCents > 0),
        frozenBudgetCents: input.ticket?.budgetCents ?? null,
        paidCents: status?.paid || input.activityPaidCents,
        heldCents: status?.held ?? 0,
        reservedCents: input.ticket?.legs.reduce((s, l) => s + l.reserved, 0) ?? 0,
    };
}
