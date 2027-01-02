import type { Order } from './order-calc';
import { productCents, totalProductCents } from './ledger/money';

export type OrderLeg = {
    limit: number;
    hundredths: number | null;
    reserved: number;
    duration: 'Day' | 'GTC';
};
export type Disposition = 'open' | 'cancelled' | 'expired';
export type StoredLeg = OrderLeg & { state: Disposition; fills: string[] };
export type Ticket = {
    date: string; symbol: string; legs: StoredLeg[];
    /** The budget this buy was sized from when it was marked (G6 C3). Absent on tickets marked before it was
     *  recorded: show "not recorded", never a recomputed split. */
    budgetCents?: number;
    /** Manual corporate-action attestation recorded with the mark (G6 B5), when the feed could not verify. */
    actionAttested?: { source: string };
};
export type Execution = { id: string; date: string; symbol: string; qty: number; price: number; spent: number; brokerOrderId?: string };

export function snapshot(orders: Order[]): OrderLeg[] {
    return orders.map((o, i) => ({
        duration: i === 0 ? 'Day' : 'GTC',
        limit: o.L, reserved: o.reserved,
        hundredths: o.mode === 'amt' ? null : o.mode === 'frac' ? o.qh : o.n * 100,
    }));
}

/** Clients only supply the original terms. They cannot initialize a cancelled or filled leg. */
export function validateTicket(value: OrderLeg[], ladder: boolean) {
    if (!Array.isArray(value) || !value.length || value.length > (ladder ? 3 : 1)) return null;
    const result: StoredLeg[] = [];
    for (const leg of value) {
        if (!leg || typeof leg !== 'object') return null;
        const { duration, limit, hundredths, reserved } = leg;
        if (duration !== (result.length ? 'GTC' : 'Day') || !Number.isSafeInteger(limit) || limit < 1 ||
            !Number.isSafeInteger(reserved) || reserved < 1 || (hundredths !== null &&
            (!Number.isSafeInteger(hundredths) || hundredths < 1 || !Number.isSafeInteger(limit * hundredths) ||
                reserved !== Math.ceil(hundredths * limit / 100)))) return null;
        result.push({ duration, limit, hundredths, reserved, state: 'open', fills: [] });
    }
    return Number.isSafeInteger(result.reduce((n, l) => n + l.reserved, 0)) ? result : null;
}

export function eligibleFill(ticket: Ticket, leg: StoredLeg, fill: Execution) {
    return ticket.symbol === fill.symbol && fill.date >= ticket.date && (leg.duration !== 'Day' || fill.date === ticket.date) &&
        fill.price > 0 && fill.price * 100 <= leg.limit + 1e-6 && Number.isFinite(fill.qty) && fill.qty > 0 &&
        Number.isSafeInteger(fill.spent) && fill.spent > 0;
}

/** Never assume a matching weekly trade filled every GTC leg. Only linked ledger fills reduce a reservation.
 * If a linked record disappears or changes, restore the hold pending a new check. */
export function legBalance(ticket: Ticket, leg: StoredLeg, executions: Execution[]) {
    const fills = executions.filter(e => leg.fills.includes(e.id) && eligibleFill(ticket, leg, e));
    const spent = fills.reduce((s, e) => s + e.spent, 0);
    const qty = fills.reduce((s, e) => s + e.qty, 0);
    // The broker's debit includes fees and possibly taxes. Only executed principal
    // counts towards a dollar order. Keep the full debit for cash reporting.
    // Exact decimal principal across all fills, rounded once: per-fill
    // rounding would refuse a split fill that exactly spends the order.
    const principal = leg.hundredths === null ? totalProductCents(fills.map(e => [e.qty, e.price] as const)) : 0;
    const remaining = leg.hundredths === null ? leg.reserved - principal : Math.ceil((leg.hundredths / 100 - qty) * leg.limit - 1e-6);
    const invalid = fills.length !== leg.fills.length || !Number.isSafeInteger(spent) ||
        (leg.hundredths === null ? !Number.isSafeInteger(principal) || principal > leg.reserved : qty > leg.hundredths / 100 + 1e-7);
    const held = invalid ? leg.reserved : leg.state === 'open' ? Math.max(0, remaining) : 0;
    return { held, spent, qty, invalid, filled: !invalid && remaining <= 0 };
}

export function ticketHold(ticket: Ticket, executions: Execution[]) {
    return ticket.legs.reduce((sum, leg) => sum + legBalance(ticket, leg, executions).held, 0);
}

export type TicketStatus = {
    /** waiting: no fill posted yet · posted_unlinked: a fill is in the ledger but not linked to a leg (the
     *  reservation still stands — importing never releases it) · partial: some linked, some still held ·
     *  finished: nothing held · invalid: a linked record changed or overfills */
    status: 'waiting' | 'posted_unlinked' | 'partial' | 'finished' | 'invalid';
    held: number;
    paid: number;            // linked executions' cash debit
    candidates: Execution[]; // posted, eligible, not yet linked to any leg
    candidateCents: number;
};

/** One ticket's state for presentation (G6 C1): posting (入账), linking (核销) and reconciling (对账) are
 *  different steps, and the card must not say "awaiting receipt" once the receipt is already in the ledger.
 *  `claimed` holds execution ids linked to other tickets, so one fill is never offered twice. */
export function ticketStatus(ticket: Ticket, executions: Execution[], claimed: ReadonlySet<string> = new Set()): TicketStatus {
    const balances = ticket.legs.map((leg) => legBalance(ticket, leg, executions));
    const held = balances.reduce((s, b) => s + b.held, 0);
    const paid = balances.reduce((s, b) => s + b.spent, 0);
    const linked = new Set(ticket.legs.flatMap((leg) => leg.fills));
    // A candidate must be linkable to some open leg: a fill larger than the
    // leg's remaining shares (or, for a dollar leg, principal past the
    // reserve) can never reconcile, so offering it only misleads (L6-11).
    const linkable = (leg: StoredLeg, i: number, e: Execution) => leg.state === 'open' && !balances[i].filled &&
        eligibleFill(ticket, leg, e) && (leg.hundredths === null
            ? productCents(e.qty, e.price) <= balances[i].held
            : e.qty <= leg.hundredths / 100 - balances[i].qty + 1e-7);
    const candidates = executions.filter((e) => !linked.has(e.id) && !claimed.has(e.id) &&
        ticket.legs.some((leg, i) => linkable(leg, i, e)));
    // Candidates can be either/or alternatives for the same leg; the amount
    // awaiting a link decision never exceeds the hold it could release.
    const candidateCents = Math.min(held, candidates.reduce((s, e) => s + e.spent, 0));
    const status = balances.some((b) => b.invalid) ? 'invalid'
        : held === 0 ? 'finished'
        : paid > 0 ? 'partial'
        : candidates.length ? 'posted_unlinked'
        : 'waiting';
    return { status, held, paid, candidates, candidateCents };
}
