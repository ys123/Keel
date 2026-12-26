// What the ledger is worth: per holding market value, cost basis, unrealized and realized gain, and the
// distributions each ETF has paid net of US withholding. Money stays in integer cents; a price is a plain number.
//
// Cost basis is average cost: a buy adds what it cost in cash (fees included), a sell takes out the same share of
// the cost as of the shares sold. Withholding is any cash movement whose Action names it (Schwab writes
// "NRA Tax Adj"); a positive adjustment (a refund) counts against it.

import { roundQty } from '@/lib/ledger/money';

export type ValueEntry = {
    unsettled?: boolean;
    kind: 'fill' | 'cash_flow';
    postedDate: string;
    effectiveDate: string;
    amountCents: number;
    action: string;
    symbol?: string;
    qty?: number;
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
    boughtCents: number;        // everything ever paid for buys (fees included), never reduced by sells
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

const byDate = (a: ValueEntry, b: ValueEntry) =>
    a.effectiveDate.localeCompare(b.effectiveDate) || a.postedDate.localeCompare(b.postedDate)
    // same day: buys before sells so a same-day round trip never sells from zero
    || Math.sign((b.qty ?? 0) - (a.qty ?? 0));

type Acc = { qty: number; costCents: number; realizedCents: number; gross: number; tax: number; bought: number };

type Prices = Readonly<Record<string, number | null | undefined>>;

export function valueLedger(entries: readonly ValueEntry[], prices: Prices): LedgerValue {
    return ledgerReplay(entries)(null, prices);
}

/** Reuse the same average-cost book for successive snapshots. Dates must increase.
 * A null cutoff consumes all remaining entries (the one-shot ledger valuation). */
export function ledgerReplay(entries: readonly ValueEntry[]) {
    const sorted = [...entries].sort(byDate);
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

    function apply(e: ValueEntry) {
        if (e.unsettled) receivable += e.amountCents;
        else cashCents += e.amountCents;
        const symbol = (e.symbol ?? '').toUpperCase();
        if (e.kind === 'fill') {
            if (!symbol || !e.qty) return;
            const a = get(symbol);
            if (e.amountCents === 0 && /^CA\b/.test(e.action)) {
                a.qty = roundQty(a.qty + e.qty);
                return;
            }
            if (e.qty > 0) {
                a.qty = roundQty(a.qty + e.qty);
                a.costCents = a.qty <= 0 ? 0 : a.costCents - e.amountCents;
                a.bought += -e.amountCents;
            } else {
                const sold = Math.min(-e.qty, Math.max(0, a.qty));
                const removed = a.qty > 0 ? Math.round((a.costCents * sold) / a.qty) : 0;
                a.qty = roundQty(a.qty + e.qty);
                a.costCents = a.qty === 0 ? 0 : a.costCents - removed;
                if (a.qty >= 0) a.realizedCents += e.amountCents - removed;
            }
        } else if (e.type === 'deposit') {
            depositsCents += e.amountCents;
        } else if (e.type === 'distribution' && symbol) {
            get(symbol).gross += e.amountCents;
        } else if (symbol && isWithholding(e.action)) {
            get(symbol).tax += e.amountCents;
        }
    }

    return (date: string | null, prices: Prices): LedgerValue => {
        if (date !== null && date < previous) throw new RangeError('Ledger replay cannot rewind');
        previous = date ?? '\uffff';
        while (cursor < sorted.length && (date === null || sorted[cursor].effectiveDate <= date)) apply(sorted[cursor++]);
        return snapshot(acc, cashCents, depositsCents, prices, receivable);
    };
}

function snapshot(acc: Map<string, Acc>, cashCents: number, depositsCents: number, prices: Prices, receivable: number): LedgerValue {
    const missingPrices: string[] = [];
    const positions: PositionValue[] = [...acc.entries()]
        .filter(([, a]) => a.qty !== 0 || a.realizedCents !== 0 || a.gross !== 0 || a.tax !== 0)
        .map(([symbol, a]) => {
            const p = prices[symbol];
            const price = typeof p === 'number' && Number.isFinite(p) && p > 0 ? p : null;
            if (a.qty !== 0 && price === null) missingPrices.push(symbol);
            const marketValueCents = a.qty === 0 ? 0 : price === null ? null : Math.round(a.qty * price * 100) || 0;
            const unrealizedCents = marketValueCents === null ? null : marketValueCents - a.costCents;
            const totalReturnCents = unrealizedCents === null ? null : unrealizedCents + a.realizedCents + a.gross + a.tax;
            return {
                symbol, qty: a.qty, costCents: a.costCents, price, marketValueCents, unrealizedCents,
                unrealizedPct: unrealizedCents !== null && a.costCents > 0 ? unrealizedCents / a.costCents : null,
                realizedCents: a.realizedCents,
                distributionsGrossCents: a.gross, withholdingCents: a.tax, distributionsNetCents: a.gross + a.tax,
                boughtCents: a.bought,
                totalReturnCents,
                totalReturnPct: totalReturnCents !== null && a.bought > 0 ? totalReturnCents / a.bought : null,
            };
        })
        .sort((x, y) => Number(y.qty !== 0) - Number(x.qty !== 0) || x.symbol.localeCompare(y.symbol));

    const sum = (f: (p: PositionValue) => number) => positions.reduce((s, p) => s + f(p), 0);
    const marketValueCents = missingPrices.length ? null : sum((p) => p.marketValueCents ?? 0);
    const costCents = sum((p) => p.costCents);
    const accountValueCents = marketValueCents === null ? null : marketValueCents + cashCents + receivable;
    const boughtCents = [...acc.values()].reduce((total, a) => total + a.bought, 0);
    const unrealizedCents = marketValueCents === null ? null : marketValueCents - costCents;
    const totalReturnCents = unrealizedCents === null ? null : unrealizedCents + sum((p) => p.realizedCents) + sum((p) => p.distributionsNetCents);
    return {
        positions,
        cashCents,
        depositsCents,
        totals: {
            costCents,
            marketValueCents,
            unrealizedCents,
            realizedCents: sum((p) => p.realizedCents),
            distributionsGrossCents: sum((p) => p.distributionsGrossCents),
            withholdingCents: sum((p) => p.withholdingCents),
            distributionsNetCents: sum((p) => p.distributionsNetCents),
            boughtCents,
            totalReturnCents,
            totalReturnPct: totalReturnCents !== null && boughtCents > 0 ? totalReturnCents / boughtCents : null,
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
        totalReturnPct: totalReturnCents !== null && boughtCents > 0 ? totalReturnCents / boughtCents : null,
        accountValueCents: addNullable((t) => t.accountValueCents),
        totalGainCents: addNullable((t) => t.totalGainCents),
    };
}
