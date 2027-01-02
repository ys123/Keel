import type { LedgerEntry } from '@/lib/actions/ledger.actions';
import { isShareTransfer, isWithholding, ledgerDay } from './value';

export const kinds = ['buy', 'sell', 'income', 'distribution', 'tax', 'reinvestment', 'deposit', 'withdrawal', 'transfer', 'fees', 'unsettled', 'other'] as const;
export const sources = ['manual', 'schwab_csv', 'ibkr_flex'] as const;
export type ListedEntry = LedgerEntry & { account: string; portfolioName: string };
export const fields = ['symbol', 'kind', 'source', 'from', 'to', 'entry', 'exact'] as const;
export type Filters = Partial<Record<typeof fields[number], string>>;

export function ledgerFilters(params: Pick<URLSearchParams, 'get'>): Filters {
    const result: Filters = {};
    for (const key of fields) {
        const v = params.get(key);
        if (!v || v.length > 100) continue;
        if (key === 'kind' && !kinds.some(k => k === v)) continue;
        if (key === 'source' && !sources.some(k => k === v)) continue;
        if ((key === 'from' || key === 'to') && !/^\d{4}-\d{2}-\d{2}$/.test(v)) continue;
        // G6 C-17: links that mean one symbol (contribution trace, holdings) carry exact=1; the search box the
        // user types in stays fuzzy.
        if (key === 'exact' && v !== '1') continue;
        result[key] = v;
    }
    return result;
}

export function recordKind(row: LedgerEntry) {
    if (isShareTransfer(row)) return 'transfer';
    if (row.kind === 'fill') return row.reinvestment ? 'reinvestment' : row.qty > 0 ? 'buy' : 'sell';
    if (isWithholding(row.action)) return 'tax';
    return row.type === 'deposit' && row.amountCents < 0 ? 'withdrawal' : row.type;
}

export function recordMatches(row: ListedEntry, account: string | null, f: Filters) {
    if (account && row.account !== account) return false;
    if (f.source && row.source !== f.source) return false;
    const day = ledgerDay(row);
    if ((f.from && day < f.from) || (f.to && day > f.to)) return false;
    if (f.kind === 'income') {
        if (row.kind !== 'cash_flow' || (row.type !== 'distribution' && !isWithholding(row.action))) return false;
    } else if (f.kind === 'fees') {
        if (row.kind !== 'fill' || !row.feesCents) return false;
    } else if (f.kind === 'unsettled') {
        if (row.kind !== 'fill' || !row.unsettled) return false;
    } else if (f.kind && recordKind(row) !== f.kind) return false;
    const text = f.symbol?.trim().toUpperCase();
    if (!text) return true;
    if (f.exact === '1') return row.symbol?.toUpperCase() === text;
    return [row.symbol, row.action, row.description, row.id, row.portfolioName].some(v => v?.toUpperCase().includes(text));
}
