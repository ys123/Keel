import type { DecisionLeg, RecordedDecision } from '@/lib/order-decision';

export type Receipt = {
    status: 'accepted' | 'cancelled' | 'fill'; leg: number; ref: string;
    fillId?: string; qty?: number; price?: number; feesCents?: number;
};
export type Execution = {
    account: string; ref: string; symbol: string; date: string; leg: number; price: number; tif: string;
    requested: number; matched: number; active: number | null; cancelled: number;
    status: 'placed' | 'accepted' | 'partial' | 'cancelled' | 'settled' | 'unknown';
};

export function execution(d: RecordedDecision, leg: DecisionLeg, i: number, receipts: Receipt[]): Execution {
    const mine = receipts.filter(r => r.ref === d.ref && r.leg === i);
    const qty = (n: number) => Math.round(n * 1e6) / 1e6;
    const requested = leg.mode === 'whole' ? leg.n : leg.mode === 'frac' ? leg.qh / 100 : 0;
    const matched = qty(mine.reduce((s,r) => s + (r.status === 'fill' ? r.qty ?? 0 : 0), 0));
    const remaining = qty(requested - matched);
    const cancelled = mine.some(r => r.status === 'cancelled');
    const accepted = mine.some(r => r.status === 'accepted');
    const unknown = leg.mode === 'amt' || remaining < 0 || mine.some(r => r.status === 'fill' && !r.qty);
    return { account: d.account, ref: d.ref, symbol: d.symbol, date: d.date, leg: i, price: leg.L / 100, tif: leg.tif,
        requested, matched, active: unknown ? null : cancelled ? 0 : remaining, cancelled: cancelled && !unknown ? remaining : 0,
        status: unknown ? 'unknown' : remaining === 0 ? 'settled' : cancelled ? 'cancelled' :
            matched > 0 ? 'partial' : accepted ? 'accepted' : 'placed' };
}
