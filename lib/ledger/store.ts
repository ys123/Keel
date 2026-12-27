import 'server-only';
import { createHash } from 'node:crypto';
import { connectToDatabase } from '@/database/mongoose';
import { cashFlowModel, fillModel, ledgerImportModel, ledgerStatementModel } from '@/database/models/ledger.model';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { newRows } from '@/lib/ledger/derive';
import { SCHWAB_REINVEST_DIVIDEND } from '@/lib/ledger/reinvestment';
import type { CashFlowRow, FillRow, LedgerAccount } from '@/lib/ledger/types';

// Do not silently duplicate or delete a row booked as the wrong kind by an old importer.
export class ReinvestmentImportConflict extends Error {
    constructor() { super('Historical reinvestment row conflicts with a previously imported record; reconcile and correct it before importing.'); }
}

export class FlexConflict extends Error {
    constructor(readonly ref: string) { super('Conflicting Flex transaction. Reconcile before retrying.'); }
}

// A rejected trade cannot refresh the import date or leave a previous
// successful import usable. Keep only its key and the file digest. A
// corrected report must contain the affected execution to release it.
export async function quarantineTrade(userId: string, account: LedgerAccount, ref: string, text: string) {
    const db = await connectToDatabase();
    const fileSha256 = createHash('sha256').update(text).digest('hex');
    await ledgerImportModel(db).updateOne(
        { userId, account, source: 'ibkr_flex', state: 'failed', requiredTradeRef: ref },
        { $setOnInsert: { fileSha256, added: 0, skipped: 0, warnings: [] } },
        { upsert: true },
    );
}

// Compare the economic fields of pre-v2 Schwab rows too. Match occurrences
// within one portfolio and preserve legitimately identical executions.
type Identity = { effectiveDate: string; postedDate: string; symbol?: string; action: string; description: string; amountCents: number };
function identity(r: Identity) {
    return JSON.stringify([r.effectiveDate, r.postedDate, r.action, r.symbol?.toUpperCase() ?? '', r.description, r.amountCents]);
}

// Writes one import (Schwab CSV, IBKR Flex pull or uploaded IBKR XML) into the ledger. Rows already there (same
// sourceRef: Schwab's row hash, IBKR's tradeID / transactionID) are skipped, so importing twice adds nothing.
export async function writeImport(userId: string, input: {
    account: LedgerAccount; source: 'schwab_csv' | 'ibkr_flex'; fileName: string; text: string;
    statement?: Parameters<typeof writeStatement>[3];
    rows: (FillRow | CashFlowRow)[]; warnings: string[];
}): Promise<{ added: number; skipped: number }> {
    const db = await connectToDatabase();
    const Fill = fillModel(db);
    const CashFlow = cashFlowModel(db);
    await Promise.all([Fill.init(), CashFlow.init()]); // unique indexes exist before the first write
    // CSV row hashes identify a transaction only within the destination Portfolio.
    // Namespace new Schwab refs under the existing unique index. Read legacy refs
    // too, without rewriting the ledger. Flex transaction IDs keep their scope.
    const csv = input.source === 'schwab_csv';
    const prefix = csv ? `portfolio:${input.account}:` : '';
    const canonical = (ref: string) => prefix && ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
    const refs = input.rows.flatMap(r => csv ? [r.sourceRef, prefix + r.sourceRef] : [r.sourceRef]);
    const match = { userId, ...(csv && { account: input.account }), sourceRef: { $in: refs } };
    const old = { userId, account: input.account, source: 'schwab_csv' as const, sourceRef: /(?:^|:)schwab:[a-f0-9]{32}#\d+$/,
        effectiveDate: { $in: [...new Set(input.rows.map(r => r.effectiveDate))] } };
    const where = csv ? { $or: [match, old] } : match;
    const [storedFills, storedFlows] = await Promise.all([
        Fill.find(where).lean(), CashFlow.find(where).lean(),
    ]);
    if (csv) {
        const legacy = new Map<string, (typeof storedFills[number] | typeof storedFlows[number])[]>();
        for (const r of [...storedFills, ...storedFlows]) {
            if (canonical(r.sourceRef).startsWith('schwab:v2:')) continue;
            const key = identity(r);
            const group = legacy.get(key) ?? [];
            group.push(r);
            legacy.set(key, group);
        }
        for (const row of input.rows) {
            const group = legacy.get(identity(row));
            if (!group?.length) continue;
            const i = group.findIndex(r => row.kind !== 'fill' || !('qty' in r) ||
                (r.qty === row.qty && r.price === row.price && r.feesCents === row.feesCents));
            if (i >= 0) row.sourceRef = canonical(group.splice(i, 1)[0].sourceRef);
        }
    }
    const existing = new Set([...storedFills, ...storedFlows].map(r => canonical(r.sourceRef)));
    // Check conflicts inside a single batch as well as against previous
    // imports. An identical repeat is safe to skip, an amendment is not.
    if (!csv) {
        const seen = new Map<string, string>();
        for (const row of input.rows) {
            const fields = JSON.stringify([row.kind, row.action, row.symbol, row.effectiveDate, row.postedDate, row.amountCents,
                ...(row.kind === 'fill' ? [row.qty, row.price, row.feesCents, !!row.reinvestment, row.brokerOrderId] : [row.type])]);
            if (seen.has(row.sourceRef) && seen.get(row.sourceRef) !== fields) {
                throw new FlexConflict(row.sourceRef);
            }
            seen.set(row.sourceRef, fields);
        }
    }
    const oldFills = new Map(storedFills.map(r => [canonical(r.sourceRef), r]));
    const oldFlows = new Map(storedFlows.map(r => [canonical(r.sourceRef), r]));
    const tags: string[] = [];
    const transferPrices = new Map<string, number>();
    for (const row of input.rows) {
        const prior = oldFills.get(row.sourceRef) ?? oldFlows.get(row.sourceRef);
        // The broker can supply a missing price on a later export. Accept only an
        // otherwise identical, zero-cash transfer. Never replace a known price.
        if (!csv && row.kind === 'fill' && prior && 'qty' in prior && prior.source === 'ibkr_flex' &&
            row.sourceRef.startsWith('ibkr:transfer:') && /^TRANSFER\b/i.test(row.action) &&
            prior.account === input.account && prior.action === row.action && prior.symbol === row.symbol &&
            prior.effectiveDate === row.effectiveDate && prior.postedDate === row.postedDate &&
            prior.qty === row.qty && prior.feesCents === row.feesCents && !prior.amountCents && !row.amountCents &&
            prior.price === 0 && row.price > 0 && Number.isFinite(row.price)) {
            transferPrices.set(row.sourceRef, row.price);
            continue;
        }
        if (!csv && prior && (prior.account !== input.account || prior.amountCents !== row.amountCents ||
            prior.effectiveDate !== row.effectiveDate || prior.symbol !== row.symbol ||
            (row.kind === 'fill' ? !('qty' in prior) || prior.qty !== row.qty || prior.price !== row.price : !('type' in prior)))) {
            throw new FlexConflict(row.sourceRef);
        }
        if (row.kind === 'fill' && row.reinvestment) {
            if (oldFlows.has(row.sourceRef)) throw new ReinvestmentImportConflict();
            const old = oldFills.get(row.sourceRef);
            if (old && old.account === input.account && !old.reinvestment) {
                if (old.symbol !== row.symbol || old.qty !== row.qty || old.price !== row.price || old.amountCents !== row.amountCents || old.effectiveDate !== row.effectiveDate) throw new ReinvestmentImportConflict();
                tags.push(old.sourceRef);
            }
        } else if (row.kind === 'cash_flow' && row.action === SCHWAB_REINVEST_DIVIDEND && row.type === 'distribution') {
            const old = oldFlows.get(row.sourceRef);
            if ((old && old.account === input.account && old.type !== 'distribution') || oldFills.has(row.sourceRef)) throw new ReinvestmentImportConflict();
        }
    }
    const fresh = newRows(existing, input.rows);
    const skipped = input.rows.length - fresh.length;
    const Imports = ledgerImportModel(db);
    const fileSha256 = createHash('sha256').update(input.text).digest('hex');
    const batch = { userId, account: input.account, source: input.source, fileSha256 };
    const priorIncomplete = await Imports.find({ ...batch, state: { $in: ['pending', 'failed'] } }, { _id: 1 }).lean();
    const corrections = csv ? [] : await Imports.find({ userId, account: input.account, source: input.source,
        state: 'failed', requiredTradeRef: { $in: refs } }, { _id: 1 }).lean();
    const record = await Imports.create({
        userId, account: input.account, source: input.source, fileName: String(input.fileName ?? '').slice(0, 200),
        fileSha256, state: 'pending',
        added: 0, skipped, warnings: [...(tags.length ? [`Identified ${tags.length} existing dividend reinvestment trade(s); amounts and holdings unchanged.`] : []), ...input.warnings].slice(0, 50),
    });
    const importId = String(record._id);
    const strip = <T extends { kind: string }>(row: T) => { const { kind, ...rest } = row; void kind; return rest; };
    // R60: every row goes to the Portfolio the import is for (the parsers don't know the user's Portfolios)
    const fills = fresh.filter((r) => r.kind === 'fill').map((r) => ({ ...strip(r), sourceRef: prefix + r.sourceRef, account: input.account, userId, importId }));
    const flows = fresh.filter((r) => r.kind === 'cash_flow').map((r) => ({ ...strip(r), sourceRef: prefix + r.sourceRef, account: input.account, userId, importId }));
    // ordered:false + the unique index: a concurrent import of the same rows can't double one. What actually went in
    // is counted from the insert, so the import record and the reply don't claim rows another import wrote first.
    const insert = async (m: typeof Fill | typeof CashFlow, docs: object[]): Promise<number> => {
        if (!docs.length) return 0;
        try {
            return (await (m as typeof Fill).insertMany(docs, { ordered: false, throwOnValidationError: true })).length;
        } catch (e) {
            const err = e as { code?: number; insertedDocs?: unknown[]; result?: { insertedCount?: number } };
            if (err?.code !== 11000) throw e;
            const errors = (e as { writeErrors?: { code: number }[] }).writeErrors;
            if (errors?.some(item => item.code !== 11000)) throw e;
            return err.result?.insertedCount ?? err.insertedDocs?.length ?? 0;
        }
    };
    try {
        const added = (await insert(Fill, fills)) + (await insert(CashFlow, flows));
        for (const [sourceRef, price] of transferPrices) {
            const result = await Fill.updateOne({ userId, account: input.account, sourceRef, price: { $in: [0, price] } }, { $set: { price } });
            if (!result.matchedCount) throw new FlexConflict(sourceRef);
        }
        if (tags.length) await Fill.updateMany({ userId, account: input.account, sourceRef: { $in: tags } }, { $set: { reinvestment: true } });
        if (input.statement && input.source === 'ibkr_flex') await writeStatement(userId, input.account, input.source, input.statement);
        const today = nowInNewYork().date;
        const through = input.statement?.asOf && input.statement.asOf <= today ? input.statement.asOf
            : input.rows.reduce((d, r) => r.effectiveDate <= today && r.effectiveDate > d ? r.effectiveDate : d, '');
        await Imports.updateOne({ _id: record._id }, { $set: { state: 'complete', through, added, skipped: input.rows.length - added } });
        if (corrections.length) await Imports.updateMany({
            userId, account: input.account, _id: { $in: corrections.map(i => i._id) }, state: 'failed',
        }, { $set: { state: 'recovered' } });
        if (priorIncomplete.length) await Imports.updateMany({
            ...batch, _id: { $in: priorIncomplete.map(i => i._id) }, state: { $in: ['pending', 'failed'] },
        }, { $set: { state: 'recovered' } });
        return { added, skipped: input.rows.length - added };
    } catch (error) {
        await Imports.updateOne({ _id: record._id, state: 'pending' }, { $set: { state: 'failed', ...(error instanceof FlexConflict && { requiredTradeRef: error.ref }) } }).catch(() => undefined);
        throw error;
    }
}

/** What the broker shows at a date, to reconcile against: IBKR's Open Positions and Cash Report. */
export async function writeStatement(userId: string, account: LedgerAccount, source: 'manual' | 'ibkr_flex', s: { asOf: string; positions: Record<string, number>; cashCents: number; marks?: Record<string, number> }) {
    const db = await connectToDatabase();
    await ledgerStatementModel(db).updateOne(
        { userId, account, source, asOf: s.asOf },
        { $set: { positions: Object.entries(s.positions).map(([symbol, qty]) => (s.marks?.[symbol] ? { symbol, qty, markPrice: s.marks[symbol] } : { symbol, qty })), cashCents: s.cashCents }, $setOnInsert: { createdAt: new Date() } },
        { upsert: true },
    );
}
