import 'server-only';
import type { DbHandle } from '@/database/request-connection';
import { fillModel, type IFill } from '@/database/models/ledger.model';
import { productCents } from './money';

// Only broker executions have an amount/quantity invariant. Transfers, splits and
// cashless share adjustments do not. Keep the parser's original one-cent allowance.
export function amountIssue(f: Pick<IFill, 'source' | 'sourceRef' | 'importId' | 'qty' | 'price' | 'amountCents' | 'feesCents' | 'reviewedTrade'>) {
    if (f.source !== 'schwab_csv' || f.reviewedTrade || f.price <= 0 || !f.qty || !f.amountCents) return false;
    if (!f.importId && !/(?:^|:)schwab:(?:v2:)?[a-f0-9]{32}#\d+$/.test(f.sourceRef)) return false;
    const expected = -productCents(f.qty, f.price) - Math.abs(f.feesCents ?? 0);
    return !Number.isSafeInteger(expected) || Math.abs(f.amountCents - expected) > 1;
}

export const activeTrades = { 'reviewedTrade.status': { $ne: 'superseded' } } as const;

// Cheap prefilter only. Always make the final decision in decimal cents.
export async function disputedTrades(db: DbHandle, userId: string, account?: string) {
    const candidates = await fillModel(db).find({
        userId, ...(account && { account }), source: 'schwab_csv', reviewedTrade: { $exists: false },
        price: { $gt: 0 }, amountCents: { $ne: 0 },
        $expr: { $gt: [{ $abs: { $add: ['$amountCents', { $multiply: ['$price', '$qty', 100] },
            { $abs: { $ifNull: ['$feesCents', 0] } }] } }, 1] },
    }, { source: 1, sourceRef: 1, importId: 1, qty: 1, price: 1, feesCents: 1, amountCents: 1 }).lean();
    return candidates.filter(amountIssue);
}

export function replacementFor(prior: IFill, next: IFill) {
    return prior.account === next.account && prior.userId === next.userId && next.source === prior.source &&
        next.symbol === prior.symbol && next.effectiveDate === prior.effectiveDate && next.action === prior.action &&
        next.sourceRef !== prior.sourceRef && Math.sign(next.qty) === Math.sign(prior.qty) &&
        !next.reviewedTrade && !amountIssue(next) && next.price > 0 && next.amountCents !== 0;
}
