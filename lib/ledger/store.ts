import 'server-only';
import { createHash } from 'node:crypto';
import { connectToDatabase } from '@/database/mongoose';
import { cashFlowModel, fillModel, ledgerImportModel, ledgerStatementModel } from '@/database/models/ledger.model';
import { newRows } from '@/lib/ledger/derive';
import { SCHWAB_REINVEST_DIVIDEND } from '@/lib/ledger/reinvestment';
import type { CashFlowRow, FillRow, LedgerAccount } from '@/lib/ledger/types';

// Do not silently duplicate or delete a row booked as the wrong kind by an old importer.
export class ReinvestmentImportConflict extends Error {
    constructor() { super('Historical reinvestment row conflicts with a previously imported record; reconcile and correct it before importing.'); }
}

// Writes one import (Schwab CSV, IBKR Flex pull or uploaded IBKR XML) into the ledger. Rows already there (same
// sourceRef: Schwab's row hash, IBKR's tradeID / transactionID) are skipped, so importing twice adds nothing.
export async function writeImport(userId: string, input: {
    account: LedgerAccount; source: 'schwab_csv' | 'ibkr_flex'; fileName: string; text: string;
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
    const [storedFills, storedFlows] = await Promise.all([
        Fill.find(match, { sourceRef: 1, account: 1, reinvestment: 1, symbol: 1, qty: 1, price: 1, amountCents: 1, effectiveDate: 1 }).lean(),
        CashFlow.find(match, { sourceRef: 1, account: 1, type: 1 }).lean(),
    ]);
    const existing = new Set([...storedFills, ...storedFlows].map(r => canonical(r.sourceRef)));
    const oldFills = new Map(storedFills.map(r => [canonical(r.sourceRef), r]));
    const oldFlows = new Map(storedFlows.map(r => [canonical(r.sourceRef), r]));
    const tags: string[] = [];
    for (const row of input.rows) {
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
    if (tags.length) await Fill.updateMany({ userId, account: input.account, sourceRef: { $in: tags }, reinvestment: { $ne: true } }, { $set: { reinvestment: true } });
    const fresh = newRows(existing, input.rows);
    const skipped = input.rows.length - fresh.length;
    const record = await ledgerImportModel(db).create({
        userId, account: input.account, source: input.source, fileName: String(input.fileName ?? '').slice(0, 200),
        fileSha256: createHash('sha256').update(input.text).digest('hex'),
        added: fresh.length, skipped, warnings: [...(tags.length ? [`Identified ${tags.length} existing dividend reinvestment trade(s); amounts and holdings unchanged.`] : []), ...input.warnings].slice(0, 50),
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
            return (await (m as typeof Fill).insertMany(docs, { ordered: false })).length;
        } catch (e) {
            const err = e as { code?: number; insertedDocs?: unknown[]; result?: { insertedCount?: number } };
            if (err?.code !== 11000) throw e;
            return err.result?.insertedCount ?? err.insertedDocs?.length ?? 0;
        }
    };
    const added = (await insert(Fill, fills)) + (await insert(CashFlow, flows));
    if (added !== fresh.length) {
        await ledgerImportModel(db).updateOne({ _id: record._id }, { $set: { added, skipped: input.rows.length - added } });
    }
    return { added, skipped: input.rows.length - added };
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
