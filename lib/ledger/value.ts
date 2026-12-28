// What the ledger is worth: per holding market value, cost basis, unrealized and realized gain, and the
// distributions each ETF has paid net of US withholding. Money stays in integer cents; a price is a plain number.
//
// Cost basis is average cost: a buy adds what it cost in cash (fees included), a sell takes out the same share of
// the cost as of the shares sold. Withholding is any cash movement whose Action names it (Schwab writes
// "NRA Tax Adj"); a positive adjustment (a refund) counts against it.

import { productCents, removedBasis, roundQty } from '@/lib/ledger/money';

export type ValueEntry = {
    unsettled?: boolean;
    kind: 'fill' | 'cash_flow';
    postedDate: string;
    effectiveDate: string;
    amountCents: number;
    action: string;
    symbol?: string;
    qty?: number;
    executionTime?: string;
    price?: number;
    reinvestment?: boolean;
    type?: string; // cash_flow only: deposit | distribution | other
};

export type PositionValue = {
    symbol: string;
    qty: number;
    costCents: number;
    price: number | null;
    marketValueCents: number | null;
    unrealizedCents: number | null;
    unrealizedPct: number | null; // of cost, e.g. 0.0123 = 1.23 %
    realizedCents: number;
    distributionsGrossCents: number;
    withholdingCents: number;   // negative: what was held back
    distributionsNetCents: number;
    boughtCents: number;        // cumulative purchases (including DRIP and fees) plus inbound transfers
    // Total return = unrealized + realized + distributions after withholding: what holding it has earned, with the
    // ex-dividend price drop and the payout counted together. null when the symbol has no price.
    totalReturnCents: number | null;
    totalReturnPct: number | null; // of boughtCents
};

export type LedgerValue = {
    positions: PositionValue[]; // held now, then closed positions that still have realized gain or distributions
    cashCents: number;
    depositsCents: number;      // net money put in (deposits minus withdrawals)
    totals: {
        missingBasis?: boolean;
        costCents: number;
        marketValueCents: number | null;  // null when a held symbol has no price
        unrealizedCents: number | null;
        realizedCents: number;
        distributionsGrossCents: number;
        withholdingCents: number;
        distributionsNetCents: number;
        boughtCents: number;
        totalReturnCents: number | null;
        totalReturnPct: number | null;
        accountValueCents: number | null; // market value + cash
        totalGainCents: number | null;    // account value − net deposits
    };
    missingPrices: string[];
};

export const WITHHOLDING_PATTERN = /\bNRA\b|withholding|foreign tax/i;
export const isWithholding = (action: string) => WITHHOLDING_PATTERN.test(action);

// A fill changes exposure on its trade date, even if proceeds settle
// later. A positive cash movement is not an asset until it posts.
export function distributionDay(e: { postedDate?: string; effectiveDate: string }) {
    return e.postedDate && e.postedDate > e.effectiveDate ? e.postedDate : e.effectiveDate;
}

export function ledgerDay(e: Pick<ValueEntry, 'kind' | 'postedDate' | 'effectiveDate' | 'amountCents' | 'type'> & { action?: string }) {
    if (e.kind === 'cash_flow' && (e.type === 'distribution' || isWithholding(e.action ?? ''))) return distributionDay(e);
    return e.kind === 'cash_flow' && e.amountCents > 0 && e.postedDate > e.effectiveDate ? e.postedDate : e.effectiveDate;
}

// In-kind transfers are external flows, never cash or trade proceeds.
export function isShareTransfer(e: { kind: string; action?: string; amountCents: number }) {
    return e.kind === 'fill' && e.amountCents === 0 && /^TRANSFER\b/i.test(e.action ?? '');
}

export function transferValue(e: { kind: string; action?: string; amountCents: number; price?: number; qty?: number }) {
    if (!isShareTransfer(e)) return 0;
    if (!e.qty || !e.price || e.price <= 0) return null;
    const amount = productCents(e.qty, e.price);
    return Number.isSafeInteger(amount) ? amount : null;
}

// A split changes the units in which that session's trades are reported.
// In particular a reverse split is a negative quantity, not an end-of-day sale.
const shareAdjustment = (r: ValueEntry) => r.kind === 'fill' && /^CA\b/.test(r.action);
// Use one ordering rule per symbol and day. Comparing timestamps only when
// both sides have one would make sort non-transitive in mixed legacy data.
export function orderedEntries<T extends ValueEntry>(entries: readonly T[]) {
    const key = (r: T) => r.effectiveDate + '/' + r.symbol;
    const groups = new Map<string, { times: Set<string>; buy: boolean; sell: boolean; unknown: boolean }>();
    const estimated = new Set<string>();
    for (const r of entries) {
        if (r.kind !== 'fill' || shareAdjustment(r)) continue;
        const k = key(r);
        const g = groups.get(k) ?? { times: new Set<string>(), buy: false, sell: false, unknown: false };
        if (!r.executionTime || g.times.has(r.executionTime)) g.unknown = true;
        else g.times.add(r.executionTime);
        if ((r.qty ?? 0) > 0) g.buy = true;
        else g.sell = true;
        if (g.unknown && g.buy && g.sell && r.symbol) estimated.add(r.symbol);
        groups.set(k, g);
    }
    const sorted = [...entries].sort((a, b) =>
        ledgerDay(a).localeCompare(ledgerDay(b)) || Number(shareAdjustment(b)) - Number(shareAdjustment(a))
        || (a.symbol ?? '').localeCompare(b.symbol ?? '') || a.kind.localeCompare(b.kind)
        || (groups.get(key(a))?.unknown ? 0 : (a.executionTime ?? '').localeCompare(b.executionTime ?? ''))
        || (b.qty ?? 0) - (a.qty ?? 0)
        || a.postedDate.localeCompare(b.postedDate) || a.amountCents - b.amountCents);
    return { sorted, estimatedCost: [...estimated].sort() };
}

type Acc = { missingBasis?: boolean; transferGain?: number; qty: number; costCents: number; realizedCents: number; gross: number; tax: number; bought: number };

type Prices = Readonly<Record<string, number | null | undefined>>;

export function valueLedger(entries: readonly ValueEntry[], prices: Prices): LedgerValue {
    return ledgerReplay(entries)(null, prices);
}

/** Reuse the same average-cost book for successive snapshots. Dates must increase.
 * A null cutoff consumes all remaining entries (the one-shot ledger valuation). */
export function ledgerReplay(entries: readonly ValueEntry[]) {
    const { sorted } = orderedEntries(entries);
    let cursor = 0;
    let previous = '';
    const acc = new Map<string, Acc>();
    const get = (s: string) => {
        let a = acc.get(s);
        if (!a) acc.set(s, (a = { qty: 0, costCents: 0, realizedCents: 0, gross: 0, tax: 0, bought: 0 }));
        return a;
    };
    let cashCents = 0;
    let receivable = 0;
    let depositsCents = 0;
    let otherGross = 0, otherTax = 0;

    function apply(e: ValueEntry) {
        if (e.unsettled) receivable += e.amountCents;
        else cashCents += e.amountCents;
        const symbol = (e.symbol ?? '').toUpperCase();
        if (e.kind === 'fill') {
            if (!symbol || !e.qty) return;
            const a = get(symbol);
            if (shareAdjustment(e)) {
                a.qty += e.qty;
                // A cash component of a corporate action is not a negative buy.
                if (e.amountCents >= 0) a.realizedCents += e.amountCents;
                else { a.costCents -= e.amountCents; a.bought -= e.amountCents; }
                return;
            }
            const transfer = isShareTransfer(e);
            if (transfer && e.qty > 0) {
                // Do not fabricate a cash debit or a weekly purchase.
                const basis = transferValue(e) ?? 0;
                a.qty += e.qty;
                a.costCents += basis;
                a.bought += basis;
                if (!basis) a.missingBasis = true;
                depositsCents += basis;
                return;
            }
            if (e.qty > 0) {
                a.qty += e.qty;
                a.costCents = a.qty <= 0 ? 0 : a.costCents - e.amountCents;
                a.bought += -e.amountCents;
            } else {
                const sold = Math.min(-e.qty, Math.max(0, a.qty));
                const removed = removedBasis(a.costCents, sold, a.qty);
                a.qty += e.qty;
                if (Math.abs(a.qty) < 1e-12) a.qty = 0;
                a.costCents = a.qty === 0 ? 0 : a.costCents - removed;
                // The amount withdrawn is the declared transfer value, even when it
                // differs from the cost removed from the position. No cash or realized sale.
                if (transfer) {
                    const exported = transferValue(e);
                    depositsCents += exported ?? -removed;
                    if (exported == null) a.missingBasis = true;
                    else a.transferGain = (a.transferGain ?? 0) - exported - removed;
                }
                else if (a.qty >= 0) a.realizedCents += e.amountCents - removed;
            }
        } else if (e.type === 'deposit') {
            depositsCents += e.amountCents;
        } else if (e.type === 'distribution') {
            if (symbol) get(symbol).gross += e.amountCents;
            else otherGross += e.amountCents;
        } else if (isWithholding(e.action)) {
            if (symbol) get(symbol).tax += e.amountCents;
            else otherTax += e.amountCents;
        }
    }

    return (date: string | null, prices: Prices): LedgerValue => {
        if (date !== null && date < previous) throw new RangeError('Ledger replay cannot rewind');
        previous = date ?? '\uffff';
        while (cursor < sorted.length && (date === null || ledgerDay(sorted[cursor]) <= date)) apply(sorted[cursor++]);
        return snapshot(acc, cashCents, depositsCents, prices, receivable, otherGross, otherTax);
    };
}

function snapshot(acc: Map<string, Acc>, cashCents: number, depositsCents: number, prices: Prices, receivable: number, otherGross: number, otherTax: number): LedgerValue {
    const missingPrices: string[] = [];
    const positions: PositionValue[] = [...acc.entries()]
        .filter(([, a]) => roundQty(a.qty) !== 0 || a.realizedCents !== 0 || a.gross !== 0 || a.tax !== 0 || !!a.transferGain)
        .map(([symbol, state]) => {
            const a = { ...state, qty: roundQty(state.qty) };
            const p = prices[symbol];
            const price = typeof p === 'number' && Number.isFinite(p) && p > 0 ? p : null;
            if (a.qty !== 0 && price === null) missingPrices.push(symbol);
            const marketValueCents = a.qty === 0 ? 0 : price === null ? null : productCents(a.qty, price);
            const unrealizedCents = marketValueCents === null ? null : marketValueCents - a.costCents;
            const totalReturnCents = unrealizedCents === null ? null : unrealizedCents + a.realizedCents + a.gross + a.tax + (a.transferGain ?? 0);
            return {
                symbol, qty: a.qty, costCents: a.costCents, price, marketValueCents, unrealizedCents,
                unrealizedPct: unrealizedCents !== null && a.costCents > 0 ? unrealizedCents / a.costCents : null,
                realizedCents: a.realizedCents,
                distributionsGrossCents: a.gross, withholdingCents: a.tax, distributionsNetCents: a.gross + a.tax,
                boughtCents: a.bought,
                totalReturnCents,
                totalReturnPct: totalReturnCents !== null && !a.missingBasis && a.bought > 0 ? totalReturnCents / a.bought : null,
            };
        })
        .sort((x, y) => Number(y.qty !== 0) - Number(x.qty !== 0) || x.symbol.localeCompare(y.symbol));

    const sum = (f: (p: PositionValue) => number) => positions.reduce((s, p) => s + f(p), 0);
    const marketValueCents = missingPrices.length ? null : sum((p) => p.marketValueCents ?? 0);
    const costCents = sum((p) => p.costCents);
    const accountValueCents = marketValueCents === null ? null : marketValueCents + cashCents + receivable;
    const boughtCents = [...acc.values()].reduce((total, a) => total + a.bought, 0);
    const unrealizedCents = marketValueCents === null ? null : marketValueCents - costCents;
    const totalReturnCents = unrealizedCents === null ? null : sum(p => p.totalReturnCents ?? 0) + otherGross + otherTax;
    const missingBasis = [...acc.values()].some(a => a.missingBasis);
    return {
        positions,
        cashCents,
        depositsCents,
        totals: {
            costCents,
            marketValueCents,
            unrealizedCents,
            realizedCents: sum((p) => p.realizedCents),
            distributionsGrossCents: sum((p) => p.distributionsGrossCents) + otherGross,
            withholdingCents: sum((p) => p.withholdingCents) + otherTax,
            distributionsNetCents: sum((p) => p.distributionsNetCents) + otherGross + otherTax,
            boughtCents,
            totalReturnCents,
            ...(missingBasis && { missingBasis }),
            totalReturnPct: totalReturnCents !== null && !missingBasis && boughtCents > 0 ? totalReturnCents / boughtCents : null,
            accountValueCents,
            totalGainCents: accountValueCents === null ? null : accountValueCents - depositsCents,
        },
        missingPrices,
    };
}

export type LedgerTotals = LedgerValue['totals'];

/** Two accounts' totals added up (R10: the ledger page's total row and Overview). Null stays null: a missing price in
 *  either account leaves the sum unknown. */
export function sumTotals(list: readonly LedgerTotals[]): LedgerTotals {
    const add = (f: (t: LedgerTotals) => number) => list.reduce((s, t) => s + f(t), 0);
    const addNullable = (f: (t: LedgerTotals) => number | null) => (list.some((t) => f(t) === null) ? null : add((t) => f(t) as number));
    const totalReturnCents = addNullable((t) => t.totalReturnCents);
    const boughtCents = add((t) => t.boughtCents);
    return {
        costCents: add((t) => t.costCents),
        marketValueCents: addNullable((t) => t.marketValueCents),
        unrealizedCents: addNullable((t) => t.unrealizedCents),
        realizedCents: add((t) => t.realizedCents),
        distributionsGrossCents: add((t) => t.distributionsGrossCents),
        withholdingCents: add((t) => t.withholdingCents),
        distributionsNetCents: add((t) => t.distributionsNetCents),
        boughtCents,
        totalReturnCents,
        ...(list.some(t => t.missingBasis) && { missingBasis: true }),
        totalReturnPct: totalReturnCents !== null && !list.some(t => t.missingBasis) && boughtCents > 0 ? totalReturnCents / boughtCents : null,
        accountValueCents: addNullable((t) => t.accountValueCents),
        totalGainCents: addNullable((t) => t.totalGainCents),
    };
}
