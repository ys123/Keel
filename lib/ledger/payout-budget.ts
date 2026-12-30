// Budget projection ONLY. The caller supplies one portfolio's posted USD flows
// and effective DRIP debits. Nothing here changes the date or value of a ledger row.
import { WITHHOLDING_PATTERN } from './value';

type Event = { effectiveDate: string; postedDate?: string; symbol?: string; source?: string; amountCents: number };
export type PayoutFlow = Event & { type: string; action?: string };
const booked = (r: Event) => r.postedDate && r.postedDate > r.effectiveDate ? r.postedDate : r.effectiveDate;
const key = (r: Event, day: string) => JSON.stringify([r.source, r.symbol?.toUpperCase(), day]);

export function payoutProjection(flows: PayoutFlow[], drips: Event[], start: string, from: string, today: string, dca: boolean) {
    const payouts = flows.filter(f => f.type === 'distribution' && f.amountCents > 0 && booked(f) <= today).map(f => ({ ...f }));
    const index = new Map<string, Set<Event>>();
    const net = new Map<Event, number>();
    for (const p of payouts) {
        net.set(p, p.amountCents);
        if (!p.symbol) continue;
        for (const day of [p.effectiveDate, p.postedDate || p.effectiveDate]) {
            const k = key(p, day);
            if (!index.has(k)) index.set(k, new Set());
            index.get(k)!.add(p);
        }
    }
    let openingDelta = 0;
    let uncertain = 0;
    const credits: { date: string; amount: number }[] = [];
    const add = (date: string, amount: number) => {
        if (date >= from && date <= today && amount) credits.push({ date, amount });
    };
    // One debit can settle only one unambiguous payout. An unrelated symbol
    // cannot release a pending broker reserve or top up another symbol's DCA.
    function attribute(r: Event, isDrip: boolean) {
        const origin = isDrip ? r.effectiveDate : booked(r);
        if (origin > today) return;
        const matches = new Set<Event>();
        if (r.symbol) for (const day of [r.effectiveDate, r.postedDate || r.effectiveDate]) {
            for (const p of index.get(key(r, day)) ?? []) matches.add(p);
        }
        const payout = matches.size === 1 ? [...matches][0] : undefined;
        if (!payout) {
            // Older, self-contained history is already reflected in opening cash.
            // No unmatched tax refund is treated as an investable dividend.
            if (origin >= start || booked(r) >= start || [...matches].some(p => booked(p) >= start)) {
                if (isDrip || matches.size > 1 || !r.symbol) uncertain += Math.abs(r.amountCents);
                else if (r.amountCents < 0 && dca) add(origin, r.amountCents);
            } else if (r.amountCents < 0 && dca) {
                // Already netted in opening cash. A merged last slot still has
                // to reserve the debit against the previous cycle's credit.
                add(origin, r.amountCents);
            }
            return;
        }
        const date = booked(payout);
        if (r.amountCents > 0 && origin > date) {
            // A later refund is new information, never backdate the additional cash.
            add(origin, r.amountCents);
            return;
        }
        net.set(payout, net.get(payout)! + r.amountCents);
        // Shift the matched charge between *budget* periods. Raw cash still
        // reserves debits immediately and positive income only when booked.
        if ((origin < start) !== (date < start)) openingDelta += date < start ? r.amountCents : -r.amountCents;
    }
    for (const f of flows) {
        if (booked(f) > today) continue;
        if (f.type === 'other' && WITHHOLDING_PATTERN.test(f.action ?? '')) attribute(f, false);
        else if (f.amountCents < 0 && (f.type === 'distribution' || dca)) add(booked(f), f.amountCents);
    }
    for (const d of drips) attribute(d, true);
    for (const [p, balance] of net) {
        if (balance < 0 && booked(p) >= start) uncertain += -balance;
        if (!p.symbol && booked(p) >= start && dca) uncertain += Math.max(0, balance);
        add(booked(p), balance);
    }
    if (![openingDelta, uncertain, ...credits.map(c => c.amount)].every(Number.isSafeInteger)) throw Error('Invalid payout allocation');
    return { openingDelta, credits, uncertain };
}
