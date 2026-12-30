import 'server-only';
import { createHash } from 'node:crypto';
import { connectToDatabase } from '@/database/mongoose';
import { cashFlowModel, fillModel, ledgerImportModel, type ILedgerImport } from '@/database/models/ledger.model';
import { elements, flexDate, num } from '@/lib/ibkr/parse';
import { flexDocument } from '@/lib/ibkr/document';
import { ledgerWrite } from './revision';
import { parseCsv } from './csv';
import { parseSchwabDate, SCHWAB_COLUMNS } from './schwab-csv';
import { parseCents } from './money';
import type { LedgerRow } from './types';

export const digest = (s: string) => createHash('sha256').update(s).digest('hex');
type Source = ILedgerImport['source'];
type Proof = { ref?: string; key: string; day: string; anonymous?: boolean };
const fingerprint = (...parts: unknown[]) => digest(JSON.stringify(parts));
export const scopeOf = (xml: string) => fingerprint([...new Set(elements(xml, 'FlexStatement').map(a => a.accountId?.trim() || ''))].sort());

// Collect the entire failed batch independently of the parser's first error.
// Only the fingerprints, never raw XML, account identifiers or CSV, are saved.
function flexProofs(xml: string): Proof[] {
    const result: Proof[] = [];
    for (const [tag, kind, levels] of [
        ['Trade', 'trade', ['EXECUTION']], ['CashTransaction', 'cash', ['DETAIL']],
        ['Transfer', 'transfer', ['DETAIL', 'TRANSFER']], ['CorporateAction', 'ca', ['DETAIL']],
    ] as const) {
        for (const a of elements(xml, tag)) {
            if (a.levelOfDetail && !levels.some(l => l === a.levelOfDetail.toUpperCase())) continue;
            const fx = kind === 'trade' && a.assetCategory === 'CASH';
            if (fx ? !/(^USD\.|\.USD$)/i.test(a.symbol) : (a.currency || 'USD') !== 'USD') continue;
            const id = (kind === 'trade' ? a.tradeID?.trim() : '') || a.transactionID?.trim() ||
                (kind === 'transfer' && a.tradeID?.trim()) || (kind === 'ca' && a.actionID?.trim());
            const day = flexDate(a.tradeDate || a.date || a.dateTime || a.reportDate || a.settleDate);
            const symbol = (a.symbol ?? '').trim().toUpperCase();
            const value = kind === 'cash' ? num(a.amount) : kind === 'transfer' ? num(a.cashTransfer ?? a.amount ?? a.quantity) : num(a.quantity);
            const discriminator = kind === 'trade' ? a.buySell : kind === 'transfer' ? a.direction : a.type;
            const ref = id ? 'ibkr:' + (kind === 'ca' && value === 0 ? 'cash' : kind) + ':' + id : undefined;
            // With neither a reliable date nor an identifier the user must
            // verify against a complete statement. Never guess by amount alone.
            const key = day && Number.isFinite(value) ? fingerprint(kind, day, symbol, discriminator, value) : '';
            result.push({ ref, key, day, anonymous: !ref });
        }
    }
    return result;
}

export function csvProofKey(r: LedgerRow) {
    return fingerprint(r.effectiveDate, r.postedDate, r.action.replace(/^CA /, ''), r.symbol, r.amountCents);
}

function csvProofs(text: string, invalidLines?: Set<number>): Proof[] {
    const table = parseCsv(text);
    const normal = (v: string) => v.trim().toLowerCase();
    const index = table.findIndex(row => SCHWAB_COLUMNS.every(c => row.some(v => normal(c) === normal(v))));
    if (index < 0) return [];
    const header = table[index].map(normal);
    return table.slice(index + 1).flatMap((row, i) => {
        const field = (c: string) => row[header.indexOf(c)]?.trim() ?? '';
        const date = parseSchwabDate(field('date'));
        const action = field('action'), symbol = field('symbol').toUpperCase(), amount = parseCents(field('amount'));
        if (!date && !action && !symbol && !field('quantity')) return [];
        const key = date && amount != null ? fingerprint(date.effectiveDate, date.postedDate, action, symbol, amount) : '';
        return [{ key, day: date?.effectiveDate ?? '', anonymous: !invalidLines || invalidLines.has(index + i + 2) }];
    });
}

export async function holdRejectedImport(userId: string, account: string, source: Source, text: string, invalidLines?: Set<number>, amountConflict = false) {
    const csv = source === 'schwab_csv';
    const xml = csv ? null : flexDocument(text);
    if (!csv && !xml && !/<FlexStatement[\s>]/.test(text)) return;
    const db = await connectToDatabase();
    const proof = csv ? csvProofs(text, invalidLines) : flexProofs(xml ?? text);
    const scope = csv ? 'csv' : scopeOf(xml ?? text);
    const fileSha256 = digest(text);
    await ledgerWrite(db, userId, account, async () => {
        const excluded: string[] = [];
        const days = [...new Set(proof.filter(p => p.anonymous).map(p => p.day))];
        if (days.length) {
            const filter = { userId, account, source, effectiveDate: { $in: days } };
            const [fills, flows] = await Promise.all([
                fillModel(db).find(filter, { sourceRef: 1 }).lean(), cashFlowModel(db).find(filter, { sourceRef: 1 }).lean(),
            ]);
            for (const r of [...fills, ...flows]) excluded.push(digest(csv ? r.sourceRef.replace(/^portfolio:[^:]+:/, '') : r.sourceRef));
        }
        const keys = proof.map(p => p.ref ? 'id:' + digest(p.ref) : p.anonymous ? p.key : 'row:' + p.key);
        const amountThrough = amountConflict ? proof.map(p => p.day).sort().at(-1) : undefined;
        const review = { scope, keys, excluded, amountThrough, ...(!csv && !xml && { prefix: text.length }) };
        await ledgerImportModel(db).updateOne({ userId, account, source, fileSha256, state: 'failed', 'review.scope': scope },
            { $setOnInsert: { added: 0, skipped: 0, warnings: [], review } }, { upsert: true });
    });
}

// Resolve a rejected upload only after a successful full correction. One
// booked row can cover one occurrence. Old and explicitly named twins cannot
// also be the missing execution. A torn database write uses separate rules.
export function resolveReviews<T extends Pick<ILedgerImport, 'fileSha256' | 'review'>>(
    holds: T[], text: string, rows: LedgerRow[], csv: boolean, claimed: Set<string>,
) {
    const resolved: { hold: T; matchedProofs: string[] }[] = [];
    if (!holds.length) return resolved;
    const scope = csv ? 'csv' : scopeOf(text);
    const ids = new Set(rows.map(r => 'id:' + digest(r.sourceRef)));
    const proofs = csv ? rows.map(r => ({
        key: csvProofKey(r), ref: r.sourceRef,
    })) : flexProofs(flexDocument(text) ?? '');
    for (const hold of holds) {
        const review = hold.review;
        if (!review || review.amountThrough || review.scope !== scope) continue;
        if (review.prefix && (text.length <= review.prefix || digest(text.slice(0, review.prefix)) !== hold.fileSha256)) continue;
        if (!review.keys.length && !review.prefix) continue;
        const required = new Set(review.keys.filter(k => k.startsWith('id:')));
        if ([...required].some(id => !ids.has(id))) continue;
        const excluded = new Set(review.excluded);
        const candidates = new Map<string, string[]>();
        const used = new Set<string>();
        for (const p of proofs) {
            if (!p.ref || used.has(p.ref)) continue;
            const id = digest(p.ref);
            if (!ids.has('id:' + id) || required.has('id:' + id)) continue;
            used.add(p.ref);
            const group = candidates.get(p.key) ?? [];
            group.push(id);
            candidates.set(p.key, group);
        }
        // Missing IDs consume new occurrences first. Already valid CSV rows
        // may match an older entry but cannot reuse a consumed occurrence.
        const matchedProofs: string[] = [];
        const unmatched = review.keys.filter(k => !k.includes(':'));
        if (!unmatched.every(key => {
            const group = candidates.get(key);
            const i = group?.findIndex(id => !excluded.has(id) && !claimed.has(id)) ?? -1;
            if (!key || !group || i < 0) return false;
            matchedProofs.push(group.splice(i, 1)[0]);
            return true;
        })) continue;
        if (!review.keys.filter(k => k.startsWith('row:')).every(k => candidates.get(k.slice(4))?.pop())) continue;
        for (const id of matchedProofs) claimed.add(id);
        resolved.push({ hold, matchedProofs });
    }
    return resolved;
}
