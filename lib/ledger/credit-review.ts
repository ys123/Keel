import 'server-only';
import { digest } from './import-review';
import type { LedgerRow } from './types';
import type { ICashFlow } from '@/database/models/ledger.model';

export type CreditChoice = 'same' | 'distinct';
export type CreditResponse = { token: string; choices: CreditChoice[] };
export type CreditCandidate = { date: string; cents: number; prior: string; incoming: string };
export class CreditReview extends Error {
    constructor(readonly token: string, readonly candidates: CreditCandidate[]) {
        super('Check overlapping Schwab credits before importing');
    }
}

// Keep each occurrence. If the original row is present in this export too,
// both are evidence of real credits; never deduplicate by date and amount.
export function compareCredits(userId: string, account: string, text: string, rows: LedgerRow[], stored: ICashFlow[],
    canonical: (ref: string) => string, aliases: Map<string, string>, response?: CreditResponse) {
    const key = (r: Pick<ICashFlow, 'postedDate' | 'effectiveDate' | 'amountCents' | 'action' | 'symbol'>) =>
        JSON.stringify([r.postedDate, r.effectiveDate, r.amountCents, r.action, r.symbol]);
    const candidates: CreditCandidate[] = [];
    const pairs: { incoming: string; prior: string }[] = [];
    const occupied = new Set(rows.map(r => r.sourceRef));
    const known = new Set(stored.map(r => canonical(r.sourceRef)));
    for (const row of rows) {
        const ref = aliases.get(row.sourceRef);
        if (ref && known.has(ref) && !occupied.has(ref) && !known.has(row.sourceRef)) {
            row.sourceRef = ref;
            occupied.add(ref);
        }
    }
    const pool = new Map<string, ICashFlow[]>();
    for (const r of stored) {
        if (r.source !== 'schwab_csv' || r.amountCents <= 0 || occupied.has(canonical(r.sourceRef))) continue;
        const list = pool.get(key(r)) ?? [];
        list.push(r);
        pool.set(key(r), list);
    }
    for (const row of rows) {
        if (row.kind !== 'cash_flow' || row.amountCents <= 0 || known.has(row.sourceRef)) continue;
        const match = pool.get(key(row))?.shift();
        if (!match) continue;
        pairs.push({ incoming: row.sourceRef, prior: canonical(match.sourceRef) });
        candidates.push({ date: row.effectiveDate, cents: row.amountCents, prior: match.description, incoming: row.description });
    }
    if (!pairs.length) return [];
    const token = digest(JSON.stringify([userId, account, digest(text), pairs]));
    if (response?.token !== token || !Array.isArray(response.choices) || response.choices.length !== pairs.length ||
        pairs.some((_, i) => response.choices[i] !== 'same' && response.choices[i] !== 'distinct')) throw new CreditReview(token, candidates);
    const decisions = pairs.map((pair, i) => ({ ...pair, choice: response.choices[i] }));
    const same = new Map(decisions.filter(d => d.choice === 'same').map(d => [d.incoming, d.prior]));
    for (const row of rows) row.sourceRef = same.get(row.sourceRef) ?? row.sourceRef;
    return decisions;
}
