// R41: reconciliation as a record, not only the latest result (requirements §8.4, §11, gate 1). Pure.
//
//   - Each statement (IBKR Flex Open Positions + Cash Report, or the Schwab numbers typed on /ledger) is one
//     reconciliation: the ledger as of the statement's date against it. The card lists the last HISTORY_ROWS.
//   - A statement's period-end price (IBKR markPrice) more than MARK_GAP from the stored close of that day (or the last
//     session before it) is flagged: either the statement or the stored bars are off.
//   - "Not reconciled this month": no matching statement dated in the current month.

import { deriveHoldings, reconcile, type ReconcileResult } from '@/lib/ledger/derive';

export const MARK_GAP = 0.001;
export const HISTORY_ROWS = 12;

type Entry = { postedDate?: string; kind: 'fill' | 'cash_flow'; effectiveDate: string; amountCents: number; symbol?: string; qty?: number; sourceRef: string };

export type StatementRecord = {
    asOf: string;
    createdAt: string;                 // ISO
    positions: Record<string, number>;
    cashCents: number | null;
    source?: 'manual' | 'ibkr_flex';
    settledCashCents?: number;
    settledAsOf?: string;
    positionsComplete?: boolean;
    marks: Record<string, number>;
};

export type HistoryRow = { asOf: string; recordedAt: string; sharesOk: boolean; cashDiffCents: number; missingPositions?: boolean; missingCash?: boolean; settledDiffCents?: number; ok: boolean };

/** The ledger on a statement's date (entries effective on or before it) against the statement. */
export function reconcileAt(entries: readonly Entry[], s: Omit<StatementRecord, 'createdAt' | 'marks'>): ReconcileResult {
    // Recompute the cash cutoff at the statement date. Today's unsettled
    // flag is transient and must never change the result of an older close.
    const flex = s.source === 'ibkr_flex';
    const atClose = entries.filter(e => e.effectiveDate <= s.asOf).map(e => ({
        ...e, unsettled: !flex && e.amountCents > 0 && !!e.postedDate && e.postedDate > s.asOf,
    }));
    // IBKR Ending Cash is trade-date cash. Settled cash excludes BOTH pending
    // buy debits and sale credits. Orders already reserve all buy debits.
    const book = deriveHoldings(atClose);
    const result = reconcile(book, { positions: s.positions, cashCents: s.cashCents ?? book.cashCents });
    if (s.positionsComplete === false) {
        result.missingPositions = true;
        result.positions = result.positions.filter(p => Object.hasOwn(s.positions, p.symbol));
    }
    if (s.cashCents == null) result.missingCash = true;
    if (s.settledCashCents != null) {
        const asOf = s.settledAsOf ?? s.asOf;
        const ledger = atClose.reduce((n, e) => n + (e.effectiveDate <= asOf && (e.postedDate || e.effectiveDate) <= asOf ? e.amountCents : 0), 0);
        result.settled = { asOf, ledger, statement: s.settledCashCents, diff: ledger - s.settledCashCents };
    }
    result.ok = result.ok && !result.missingCash && !result.missingPositions && !result.settled?.diff;
    return result;
}

/** The last HISTORY_ROWS reconciliations, newest first. */
export function reconcileHistory(statements: readonly StatementRecord[], entries: readonly Entry[]): HistoryRow[] {
    return [...statements]
        .sort((a, b) => b.asOf.localeCompare(a.asOf) || b.createdAt.localeCompare(a.createdAt))
        .slice(0, HISTORY_ROWS)
        .map((s) => {
            const r = reconcileAt(entries, s);
            const sharesOk = r.positions.every((p) => p.diff === 0);
            return { asOf: s.asOf, recordedAt: s.createdAt, sharesOk, cashDiffCents: r.cash.diff, ok: r.ok,
                ...(r.missingCash && { missingCash: true }), ...(r.missingPositions && { missingPositions: true }),
                ...(r.settled && { settledDiffCents: r.settled.diff }) };
        });
}

export type MarkGap = { symbol: string; mark: number; close: number; diffPct: number };

/** Statement prices more than MARK_GAP away from the stored close; a symbol without a close is not judged. */
export function markGaps(marks: Readonly<Record<string, number>>, close: (symbol: string) => number | null): MarkGap[] {
    const out: MarkGap[] = [];
    for (const [symbol, mark] of Object.entries(marks).sort(([a], [b]) => a.localeCompare(b))) {
        const c = close(symbol);
        if (!(c && c > 0) || !(mark > 0)) continue;
        const diff = mark / c - 1;
        if (Math.abs(diff) > MARK_GAP + 1e-12) out.push({ symbol, mark, close: c, diffPct: diff * 100 });
    }
    return out;
}

/** True when an as-of date falls in `today`'s month (YYYY-MM-DD, New York). */
export function reconciledThisMonth(recorded: readonly string[], today: string): boolean {
    const month = today.slice(0, 7);
    return recorded.some((d) => d.slice(0, 7) === month);
}

/** A matched current-month statement is the only positive reconciliation state. */
export function reconciliationCheck(reconcile: { ok: boolean } | null, currentMonth: boolean): 'reconciled' | 'reconcileBad' | 'notReconciled' {
    return reconcile && !reconcile.ok ? 'reconcileBad' : reconcile?.ok && currentMonth ? 'reconciled' : 'notReconciled';
}
