// What each view of the /ledger dashboard draws ("All" and one per Portfolio). Pure and serialisable: the page reads,
// this assembles, components/ledger/LedgerDashboard.tsx draws. Money in integer cents.

import { ledgerDay, type ValueEntry, type LedgerValue } from '@/lib/ledger/value';
import type { PortfolioSource } from '@/lib/portfolio-rules';
import {
    dividendsByMonth, flowsByMonth, lastMonths, qualitySummary, reconcileCells, sumHistories, thin, thisMonth,
    type DividendMonth, type FlowMonth, type HistoryPoint, type QualityInput, type QualitySummary, type ReconcileCell, type Close,
} from '@/lib/ledger/dashboard';

/** Colours per Portfolio (holdings, cash): the n-th Portfolio keeps its pair on every picture. */
export const PORTFOLIO_COLORS: readonly (readonly [string, string])[] = [
    ['oklch(0.80 0.13 176)', 'oklch(0.52 0.08 176)'],
    ['oklch(0.74 0.12 250)', 'oklch(0.50 0.08 250)'],
    ['oklch(0.80 0.12 80)', 'oklch(0.56 0.08 80)'],
    ['oklch(0.72 0.13 310)', 'oklch(0.50 0.08 310)'],
];
export const colorsOf = (n: number) => PORTFOLIO_COLORS[n % PORTFOLIO_COLORS.length];

export type CheckState = 'reconciled' | 'reconcileBad' | 'notReconciled';
export type DataCame =
    | { kind: 'pulled'; at: string; ok: boolean }
    | { kind: 'neverPulled' }
    | { kind: 'notConnected' }
    | { kind: 'imported'; at: string }
    | { kind: 'neverImported' }
    | { kind: 'manual' };

export type PortfolioInput = {
    id: string;
    name: string;
    source: PortfolioSource;
    role: string;
    index: number;                                // colour slot
    entries: (ValueEntry & { id: string; price?: number })[];   // newest first, as LedgerView has them
    value: LedgerValue;
    history: HistoryPoint[];
    reconcileHistory: { asOf: string; sharesOk: boolean; cashDiffCents: number }[];
    check: CheckState;
    came: DataCame;
};

export type HoldingRow = {
    account: string;
    symbol: string;
    portfolio: string;
    index: number;
    qty: number;
    sharePct: number | null;      // of the view's account value
    costCents: number;
    valueCents: number | null;
    returnCents: number | null;   // total return after withholding
    returnPct: number | null;     // of everything paid for it
    spark: number[];              // last ~30 days of closes
    nextEx: { date: string; estimated: boolean } | null;
};

export type RecentRow = { id: string; date: string; kind: 'buy' | 'reinvestment' | 'sell' | 'deposit' | 'withdrawal' | 'distribution' | 'other'; symbol: string | null; qty: number | null; action: string; portfolio: string; amountCents: number };

export type DashboardView = {
    key: string | null;                 // null: "All"
    name: string;
    source: string | null;
    asOf: string | null;                // the close the value uses
    valueCents: number | null;
    cashCents: number;
    boughtCents: number;               // cumulative buys including fees
    investedCents: number;              // net deposits
    totalReturnCents: number | null;
    totalReturnPct: number | null;
    monthCents: number | null;
    dividendsNetCents: number;
    holdingsCount: number;
    investedSharePct: number | null;    // holdings ÷ account value; null when any held symbol has no price
    /** cents is null for holdings with no price (G6 D1): unknown, never $0 next to cash at 100% */
    composition: { label: string; kind: 'holdings' | 'cash'; role: string; cents: number | null; color: string }[];
    /** Held symbols with no valuation price; the composition share is unreliable while this is non-empty */
    missingSymbols: string[];
    /** Latest ledger day in the view — the records cutoff, shown next to the valuation cutoff (asOf) */
    recordsThrough: string | null;
    history: { d: string; v: number; i: number }[];
    spark: number[];                    // last ~30 days of account value
    holdings: HoldingRow[];
    flows: FlowMonth[];
    recent: RecentRow[];
    entriesCount: number;
    dividends: DividendMonth[];
    dividendSymbols: string[];
    reconcile: { id: string; name: string; index: number; cells: ReconcileCell[]; check: CheckState }[];
    quality: QualitySummary;
    statuses: { id: string; came: DataCame; check: CheckState }[];
};

const lastDays = <T extends { date: string }>(list: readonly T[], today: string, days: number) => {
    const from = new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
    return list.filter((p) => p.date >= from);
};

function recentOf(p: PortfolioInput, e: PortfolioInput['entries'][number]): RecentRow {
    const kind: RecentRow['kind'] = e.kind === 'fill'
        ? (/^(CA|TRANSFER)\b/i.test(e.action) ? 'other' : (e.qty ?? 0) < 0 ? 'sell' : e.reinvestment ? 'reinvestment' : 'buy')
        : e.type === 'deposit' ? (e.amountCents < 0 ? 'withdrawal' : 'deposit') : e.type === 'distribution' ? 'distribution' : 'other';
    return { id: e.id, date: ledgerDay(e), kind, symbol: e.symbol ? e.symbol.toUpperCase() : null, qty: e.qty ?? null, action: e.action, portfolio: p.name, amountCents: e.amountCents };
}

/** One view: a single Portfolio, or several added up ("All"). */
export function buildView(opts: {
    key: string | null;
    name: string;
    source: string | null;
    list: readonly PortfolioInput[];
    closes: Readonly<Record<string, readonly Close[]>>;
    asOf: string | null;
    today: string;
    quality: readonly QualityInput[];
    isStock: (symbol: string) => boolean;
    nextEx: Readonly<Record<string, { date: string; estimated: boolean } | null>>;
}): DashboardView {
    const { list, today } = opts;
    const months = lastMonths(today, 6);
    const known = list.every((p) => p.value.totals.accountValueCents !== null);
    const valueCents = known ? list.reduce((s, p) => s + (p.value.totals.accountValueCents ?? 0), 0) : null;
    const holdingsValue = known ? list.reduce((s, p) => s + (p.value.totals.marketValueCents ?? 0), 0) : null;
    const bought = list.reduce((s, p) => s + p.value.totals.boughtCents, 0);
    const totalReturnCents = list.some((p) => p.value.totals.totalReturnCents === null) ? null : list.reduce((s, p) => s + (p.value.totals.totalReturnCents ?? 0), 0);
    const history = list.length === 1 ? list[0].history : sumHistories(list.map((p) => p.history));
    const monthCents = thisMonth(history, today);
    const all: ValueEntry[] = list.flatMap((p) => p.entries);

    const holdings: HoldingRow[] = list.flatMap((p) => p.value.positions.filter((x) => x.qty !== 0).map((x) => ({
        symbol: x.symbol,
        account: p.id,
        portfolio: p.name,
        index: p.index,
        qty: x.qty,
        sharePct: valueCents && x.marketValueCents !== null ? (x.marketValueCents / valueCents) * 100 : null,
        costCents: x.costCents,
        valueCents: x.marketValueCents,
        returnCents: x.totalReturnCents,
        returnPct: x.totalReturnPct === null ? null : x.totalReturnPct * 100,
        spark: lastDays(opts.closes[x.symbol] ?? [], today, 31).map((c) => c.close),
        nextEx: opts.nextEx[x.symbol] ?? null,
    }))).sort((a, b) => (b.valueCents ?? 0) - (a.valueCents ?? 0) || a.symbol.localeCompare(b.symbol));

    const recent = list.flatMap((p) => p.entries.map((e) => recentOf(p, e)))
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 3);
    const accounts = new Set(list.map((p) => p.id));
    const dividendSymbols = [...new Set(list.flatMap((p) => p.entries.filter((e) => e.kind === 'cash_flow' && e.type === 'distribution' && e.symbol && ledgerDay(e).slice(0, 7) >= months[0]).map((e) => e.symbol!.toUpperCase())))].sort();

    return {
        key: opts.key,
        name: opts.name,
        source: opts.source,
        asOf: opts.asOf,
        valueCents,
        cashCents: list.reduce((s, p) => s + p.value.cashCents, 0),
        investedCents: list.reduce((s, p) => s + p.value.depositsCents, 0),
        totalReturnCents,
        boughtCents: bought,
        totalReturnPct: totalReturnCents !== null && !list.some(p => p.value.totals.missingBasis) && bought > 0 ? (totalReturnCents / bought) * 100 : null,
        monthCents,
        dividendsNetCents: list.reduce((s, p) => s + p.value.totals.distributionsNetCents, 0),
        holdingsCount: holdings.length,
        investedSharePct: valueCents && holdingsValue !== null && valueCents > 0 ? (holdingsValue / valueCents) * 100 : null,
        composition: list.flatMap((p) => {
            const [c1, c2] = colorsOf(p.index);
            return [
                { label: p.name, kind: 'holdings' as const, role: p.role,
                    cents: p.value.totals.marketValueCents === null ? null : Math.max(0, p.value.totals.marketValueCents), color: c1 },
                { label: p.name, kind: 'cash' as const, role: p.role, cents: Math.max(0, p.value.cashCents), color: c2 },
            ];
        }),
        missingSymbols: [...new Set(list.flatMap((p) => p.value.missingPrices))].sort(),
        recordsThrough: all.length ? all.map((e) => ledgerDay(e)).sort().at(-1)! : null,
        history: thin(history, 400).map((p) => ({ d: p.date, v: p.valueCents, i: p.investedCents })),
        spark: thin(lastDays(history, today, 31), 40).map((p) => p.valueCents),
        holdings,
        flows: flowsByMonth(all, months),
        recent,
        entriesCount: all.length,
        dividends: dividendsByMonth(all, months),
        dividendSymbols,
        reconcile: list.map((p) => ({ id: p.id, name: p.name, index: p.index, cells: reconcileCells(p.reconcileHistory, months), check: p.check })),
        quality: qualitySummary(opts.quality.filter((r) => accounts.has(r.account)), `${months[0]}-01`, opts.isStock),
        statuses: list.map((p) => ({ id: p.id, came: p.came, check: p.check })),
    };
}
