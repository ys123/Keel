// Raw-input validation for a typed broker statement, shared by the form and the server action. A row with a symbol
// but an empty quantity is an unfinished row, never zero shares: Number('') is 0, so the raw strings are checked
// before any conversion. Empty positions are only the explicit cash-only confirmation.
export type StatementRowInput = { symbol?: unknown; qty?: unknown };

export function parseStatementPositions(
    rows: readonly StatementRowInput[] | undefined,
    cashOnly = false,
): { symbol: string; qty: number }[] | null {
    if (!Array.isArray(rows) || rows.length > 50) return null;
    if (cashOnly) return rows.length === 0 ? [] : null;
    // Empty positions without the explicit cash-only confirmation are an
    // unfinished form, never a cash-only statement (L6-10).
    if (rows.length === 0) return null;
    const out: { symbol: string; qty: number }[] = [];
    for (const row of rows) {
        const symbol = typeof row?.symbol === 'string' ? row.symbol.trim().toUpperCase() : '';
        const qtyRaw = typeof row?.qty === 'string' ? row.qty.trim() : '';
        // Plain decimal only: Number() would also accept 1e3 / 0x10, and an
        // unbounded quantity can only be a typo against a broker statement.
        if (!symbol || !/^\d+(\.\d+)?$/.test(qtyRaw)) return null;
        const qty = Number(qtyRaw);
        if (!Number.isFinite(qty) || qty < 0 || qty > 1_000_000_000) return null;
        out.push({ symbol, qty });
    }
    return out;
}
