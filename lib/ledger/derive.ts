// Holdings and cash are never stored: they are worked out from fills and cash flows every time, then checked
// against what the broker shows (requirements §8.1).

import { productCents, roundQty } from '@/lib/ledger/money';

/** Quantity × price (less fees) contradicts the booked net amount by more than
 * rounding. One of the fields is wrong and only the broker record can say
 * which: the net amount stays the cash truth, never overwritten by qty × price,
 * but nothing may spend against it until a statement covering that day
 * reconciles cash and shares as booked (C-02). Share adjustments (price 0,
 * amount 0) are not trades and never contradict. */
export function contradictoryFill(f: { qty: number; price: number; feesCents: number; taxesCents?: number; amountCents: number; action?: string; sourceRef?: string }, source?: string): boolean {
    // A transfer-in (ACATS) fill carries its basis price and zero cash: the
    // price is not a debit, so qty x price vs amount is not a contradiction.
    if (/^TRANSFER\b/i.test(f.action ?? '') || f.sourceRef?.startsWith('ibkr:transfer:')) return false;
    if (!Number.isFinite(f.qty) || !f.qty || !Number.isFinite(f.price) || f.price <= 0) return false;
    const expected = -productCents(f.qty, f.price) - Math.abs(f.feesCents || 0) - Math.abs(f.taxesCents || 0);
    if (!Number.isFinite(expected)) return false;
    // An IBKR Flex net can carry charges beyond the stored tax (and legacy
    // rows store no tax at all), so it gets the importer's own band
    // (max($1, 1%)); a gap beyond that (the
    // 19-shares-netting-95 case is 90%) still contradicts. Schwab and manual
    // rows store their fees, so only rounding is tolerated there.
    const tolerance = source === 'ibkr_flex' ? Math.max(100, Math.abs(expected) * 0.01) : 1;
    return Math.abs(expected - f.amountCents) > tolerance;
}

type Entry = { unsettled?: boolean; kind: 'fill' | 'cash_flow'; amountCents: number; symbol?: string; qty?: number; sourceRef: string };

export type Holdings = { positions: Record<string, number>; cashCents: number };

export function deriveHoldings(entries: readonly Entry[]): Holdings {
    const positions: Record<string, number> = {};
    let cashCents = 0;
    for (const e of entries) {
        if (!e.unsettled) cashCents += e.amountCents;
        if (e.kind === 'fill' && e.symbol && e.qty) positions[e.symbol] = (positions[e.symbol] ?? 0) + e.qty;
    }
    for (const s of Object.keys(positions)) {
        positions[s] = roundQty(positions[s]);
        if (positions[s] === 0) delete positions[s];
    }
    return { positions, cashCents };
}

// Rows from a new import that are not in the ledger yet (by sourceRef), each once.
export function newRows<T extends { sourceRef: string }>(existing: ReadonlySet<string>, incoming: readonly T[]): T[] {
    const taken = new Set(existing);
    return incoming.filter((r) => !taken.has(r.sourceRef) && (taken.add(r.sourceRef), true));
}

export type Statement = { positions: Record<string, number>; cashCents: number };
export type ReconcileResult = {
    ok: boolean;
    missingCash?: boolean;
    missingPositions?: boolean;
    settled?: { asOf: string; ledger: number; statement: number; diff: number };
    positions: { symbol: string; ledger: number; statement: number; diff: number }[];
    cash: { ledger: number; statement: number; diff: number };
};

// Gate 1: share counts equal, cash equal to the cent.
export function reconcile(ledger: Holdings, statement: Statement): ReconcileResult {
    const symbols = [...new Set([...Object.keys(ledger.positions), ...Object.keys(statement.positions)])].sort();
    const positions = symbols.map((symbol) => {
        const l = ledger.positions[symbol] ?? 0;
        const s = statement.positions[symbol] ?? 0;
        return { symbol, ledger: l, statement: s, diff: roundQty(l - s) };
    });
    const cash = { ledger: ledger.cashCents, statement: statement.cashCents, diff: ledger.cashCents - statement.cashCents };
    return { ok: positions.every((p) => p.diff === 0) && cash.diff === 0, positions, cash };
}
