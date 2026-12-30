// Yearly numbers for /performance → "Each year" (R37, requirements §10, §13). Pure: entries, closing prices and the
// valuation date come in from lib/review/store.ts.
//
// Cash-flow convention: money paid in (deposit, effectiveDate) is negative, money taken out positive; distributions
// stay in the account and are not external flows; the value on the valuation date (shares × close of the last full
// session + ledger cash) is positive. A calendar year starts from the value at the previous year's last session
// (negative), except in the year the account opened.

import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import { productCents, roundQty } from '@/lib/ledger/money';
import { isWithholding, transferValue } from '@/lib/ledger/value';
import type { LedgerAccount } from '@/lib/ledger/types';
import { xirr, type Flow } from '@/lib/review/xirr';

export type AnnualEntry = {
    account: LedgerAccount;
    kind: 'fill' | 'cash_flow';
    date: string;          // effectiveDate
    amountCents: number;
    symbol?: string;
    qty?: number;
    price?: number;
    reinvestment?: boolean;
    type?: string;         // cash_flow: deposit | distribution | other
    action?: string;
    note?: string;         // a manual sell's reason
};

/** Close of `symbol` on `date` or the latest session before it; null when unknown. */
export type CloseLookup = ((symbol: string, date: string) => number | null) & {
    splits?: { symbol: string; date: string; factor: number }[];
};
export type ValuationIssue = 'unverifiedSplit' | 'missingPrice' | 'missingTransfer' | 'noUniqueRate';

// R60: one column per Portfolio (its id) and 'all'; archived Portfolios are left out by the caller
export type Scope = LedgerAccount | 'all';

export type Period = { issue?: ValuationIssue; from: string | null; to: string; xirr: number | null; flows: number; startCents: number | null; endCents: number | null };

export type AnnualRow = {
    issues?: Record<Scope, ValuationIssue | undefined>;
    year: number;
    ytd: boolean;                       // this year so far (annualised)
    xirr: Record<Scope, number | null>;
    depositsCents: number;              // net money in during the year (both accounts)
    endValueCents: number | null;       // both accounts at the year's last session (or the valuation date)
    reinvestedCents?: number; // only explicitly dividend-funded fills; not a guess from all purchases
    reinvestmentCount?: number;
    distributionsNetCents: number;      // distributions after withholding
    // R47: what the ledger shows was paid and withheld in the year, year-end adjustments included
    distributionsGrossCents: number;
    withheldCents: number;              // positive = withheld (a refund lowers it)
    withheldRate: number | null;        // withheld ÷ gross
    sells: { date: string; symbol: string; qty: number; reason: string }[];
};

export type AnnualReview = { valuationDate: string; scopes: Scope[]; sinceOpen: Record<Scope, Period | null>; years: AnnualRow[]; names?: Record<string, string> };

/** The last NYSE session on or before `date`. */
export function lastSessionOnOrBefore(date: string, closed: ReadonlySet<string> = new Set()): string {
    let d = date;
    while (!isTradingDay(d, closed)) d = addDays(d, -1);
    return d;
}

const inScope = (e: AnnualEntry, s: Scope) => s === 'all' || e.account === s;
const isDeposit = (e: AnnualEntry) => e.kind === 'cash_flow' && e.type === 'deposit';

function missingSplit(entries: readonly AnnualEntry[], date: string, close: CloseLookup) {
    return close.splits?.some(s => {
        if (s.date > date) return false;
        const units = new Map<string, number>(), adjustments = new Map<string, number>();
        for (const e of entries) {
            if (e.kind !== 'fill' || e.symbol !== s.symbol || !e.qty) continue;
            if (e.date < s.date) units.set(e.account, (units.get(e.account) ?? 0) + e.qty);
            if (e.date === s.date && /^(CA\b|(?:reverse )?(?:stock )?split)/i.test(e.action ?? '') && !e.amountCents)
                adjustments.set(e.account, (adjustments.get(e.account) ?? 0) + e.qty);
        }
        for (const [account, before] of units) {
            if (roundQty(before) && (!(s.factor > 0) || !Number.isFinite(s.factor) ||
                roundQty(before * (s.factor - 1)) !== roundQty(adjustments.get(account) ?? 0))) return true;
        }
        return false;
    }) ?? false;
}

/** Shares × close + cash at the end of `date`; null when a held symbol has no price. */
export function valueAt(entries: readonly AnnualEntry[], date: string, close: CloseLookup): number | null {
    if (missingSplit(entries, date, close)) return null;
    let cash = 0;
    const qty = new Map<string, number>();
    for (const e of entries) {
        if (e.date > date) continue;
        cash += e.amountCents;
        if (e.kind === 'fill' && e.symbol && e.qty) qty.set(e.symbol, (qty.get(e.symbol) ?? 0) + e.qty);
    }
    let value = cash;
    for (const [symbol, raw] of qty) {
        const q = roundQty(raw);
        if (!q) continue;
        const p = close(symbol, date);
        if (p === null || !(p > 0)) return null;
        value += productCents(q, p);
    }
    return value;
}

/** External flows only: deposits as they are booked (a deposit is +cash, so −amount), then the end value. */
export function periodFlows(entries: readonly AnnualEntry[], from: string | null, to: string, startCents: number | null, endCents: number | null): Flow[] {
    const flows: Flow[] = [];
    if (from && startCents) flows.push({ date: from, cents: -startCents });
    for (const e of entries) {
        const amount = isDeposit(e) ? e.amountCents : transferValue(e);
        if (amount && (from === null || e.date > from) && e.date <= to) flows.push({ date: e.date, cents: -amount });
    }
    if (endCents) flows.push({ date: to, cents: endCents });
    return flows;
}

function period(entries: readonly AnnualEntry[], from: string | null, to: string, close: CloseLookup): Period {
    const startCents = from ? valueAt(entries, from, close) : null;
    const endCents = valueAt(entries, to, close);
    const flows = periodFlows(entries, from, to, startCents, endCents);
    const missing = endCents === null || (from !== null && startCents === null) ||
        entries.some(e => (from === null || e.date > from) && e.date <= to && transferValue(e) === null);
    const rate = missing ? null : xirr(flows);
    const issue: ValuationIssue | undefined = rate !== null ? undefined :
        missingSplit(entries,to,close) ? 'unverifiedSplit' :
        endCents === null || (from && startCents === null) ? 'missingPrice' : missing ? 'missingTransfer' : 'noUniqueRate';
    return { from, to, xirr: rate, ...(issue && { issue }), flows: flows.length, startCents, endCents };
}

export function annualReview(input: {
    entries: readonly AnnualEntry[];
    close: CloseLookup;
    today: string;              // New York date
    closed?: ReadonlySet<string>;
    /** Portfolio ids for the per-account columns, in order; default: every account in the entries */
    accounts?: readonly string[];
}): AnnualReview {
    const closed = input.closed ?? new Set<string>();
    const SCOPES: Scope[] = [...(input.accounts ?? [...new Set(input.entries.map((e) => e.account))].sort()), 'all'];
    const valuationDate = lastSessionOnOrBefore(addDays(input.today, -1), closed);
    const entries = [...input.entries].filter((e) => e.date <= valuationDate).sort((a, b) => a.date.localeCompare(b.date));
    const sinceOpen = {} as Record<Scope, Period | null>;
    for (const s of SCOPES) {
        const mine = entries.filter((e) => inScope(e, s));
        sinceOpen[s] = mine.length ? period(mine, null, valuationDate, input.close) : null;
    }
    if (!entries.length) return { valuationDate, scopes: SCOPES, sinceOpen, years: [] };

    const firstYear = Number(entries[0].date.slice(0, 4));
    const lastYear = Number(valuationDate.slice(0, 4));
    const years: AnnualRow[] = [];
    for (let y = lastYear; y >= firstYear; y--) {
        const ytd = y === lastYear;
        const to = ytd ? valuationDate : lastSessionOnOrBefore(`${y}-12-31`, closed);
        const prevEnd = lastSessionOnOrBefore(`${y - 1}-12-31`, closed);
        const issues: Record<Scope, ValuationIssue | undefined> = {};
        const xirrBy = {} as Record<Scope, number | null>;
        for (const s of SCOPES) {
            const mine = entries.filter((e) => inScope(e, s));
            if (!mine.length || mine[0].date > to) { xirrBy[s] = null; continue; }
            const opened = Number(mine[0].date.slice(0, 4)) === y;
            const result = period(mine, opened ? null : prevEnd, to, input.close);
            xirrBy[s] = result.xirr;
            if (result.issue) issues[s] = result.issue;
        }
        const inYear = entries.filter((e) => e.date.slice(0, 4) === String(y));
        years.push({
            year: y, ytd, xirr: xirrBy, issues,
            depositsCents: inYear.reduce((s, e) => s + (isDeposit(e) ? e.amountCents : transferValue(e) ?? 0), 0),
            endValueCents: valueAt(entries, to, input.close),
            ...distributionsOf(inYear),
            reinvestedCents: -inYear.filter(e => e.kind === 'fill' && e.reinvestment && (e.qty ?? 0) > 0 && e.amountCents < 0).reduce((s, e) => s + e.amountCents, 0),
            reinvestmentCount: inYear.filter(e => e.kind === 'fill' && e.reinvestment && (e.qty ?? 0) > 0 && e.amountCents < 0).length,
            sells: inYear.filter((e) => e.kind === 'fill' && (e.qty ?? 0) < 0 && e.amountCents !== 0)
                .map((e) => ({ date: e.date, symbol: e.symbol ?? '', qty: -(e.qty ?? 0), reason: e.note ?? '' })),
        });
    }
    return { valuationDate, scopes: SCOPES, sinceOpen, years };
}

/** A year's distributions: paid, withheld (same-day and adjustments, by the same rule as R27's check) and net. */
function distributionsOf(inYear: readonly AnnualEntry[]) {
    let gross = 0;
    let withheld = 0;
    for (const e of inYear) {
        if (e.kind !== 'cash_flow') continue;
        if (e.type === 'distribution') gross += e.amountCents;
        else if (isWithholding(e.action ?? '')) withheld -= e.amountCents;
    }
    return { distributionsNetCents: gross - withheld, distributionsGrossCents: gross, withheldCents: withheld, withheldRate: gross > 0 ? withheld / gross : null };
}
