import 'server-only';
import { digest, csvProofKey } from './import-review';
import type { LedgerRow } from './types';
import type { ICashFlow, IFill } from '@/database/models/ledger.model';

export type CreditChoice = 'same' | 'distinct';
export type CreditResponse = { token: string; choices: CreditChoice[] };
export type CreditCandidate = { date: string; cents: number; prior: string; incoming: string };
export class CreditReview extends Error {
    constructor(readonly token: string, readonly candidates: CreditCandidate[]) {
        super('Check overlapping Schwab transactions before importing');
    }
}

// Keep each occurrence. If the original row is present in this export too,
// both are evidence of real credits; never deduplicate by date and amount.
export function compareCredits(userId: string, account: string, text: string, rows: LedgerRow[], stored: (ICashFlow | IFill)[],
    canonical: (ref: string) => string, aliases: Map<string, string>, unmatched: Set<string>, response?: CreditResponse) {
    const key = (r: ICashFlow | IFill | LedgerRow) =>
        JSON.stringify([r.postedDate, r.effectiveDate, r.amountCents, r.action, r.symbol,
            ...('qty' in r ? ['fill', r.qty, r.price, r.feesCents] : ['cash'])]);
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
    const pool = new Map<string, (ICashFlow | IFill)[]>();
    for (const r of stored) {
        if (r.source !== 'schwab_csv' || occupied.has(canonical(r.sourceRef))) continue;
        const list = pool.get(key(r)) ?? [];
        list.push(r);
        pool.set(key(r), list);
    }
    for (const row of rows) {
        if (known.has(row.sourceRef)) continue;
        // A corrected debit already accounted for in a rejected upload
        // cannot be satisfied by one of the pre-existing twins.
        if (row.amountCents < 0 && unmatched.has(csvProofKey(row))) continue;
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
