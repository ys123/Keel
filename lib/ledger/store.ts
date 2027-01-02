import { compareCredits, CreditReview, type CreditResponse } from './credit-review';
import { resolveReviews, digest, scopeOf } from './import-review';
import { ledgerVersion, LedgerChanged, ledgerWrite } from '@/lib/ledger/revision';
import 'server-only';
import { createHash } from 'node:crypto';
import { connectToDatabase } from '@/database/mongoose';
import { cashFlowModel, fillModel, ledgerImportModel, ledgerStatementModel, type IFill, type ICashFlow } from '@/database/models/ledger.model';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { newRows } from '@/lib/ledger/derive';
import { SCHWAB_REINVEST_DIVIDEND } from '@/lib/ledger/reinvestment';
import type { CashFlowRow, FillRow, LedgerAccount } from '@/lib/ledger/types';

// Do not silently duplicate or delete a row booked as the wrong kind by an old importer.
export class ReinvestmentImportConflict extends Error {
    constructor() { super('Historical reinvestment row conflicts with a previously imported record; reconcile and correct it before importing.'); }
}

export class ClassificationConflict extends ReinvestmentImportConflict {}

export class FlexConflict extends Error {
    constructor(readonly ref: string) { super('Conflicting Flex transaction. Reconcile before retrying.'); }
}

// Only store a digest for a cash detail that arrived without its broker ID.
// A later complete row must supply the missing ID and match the original facts.
export function cashReviewRef(row: Pick<CashFlowRow, 'effectiveDate' | 'symbol' | 'action' | 'amountCents'>) {
    const facts = JSON.stringify([row.effectiveDate, row.symbol, row.action, row.amountCents]);
    return 'missing:cash:' + createHash('sha256').update(facts).digest('hex');
}

async function quarantine(userId: string, account: LedgerAccount, ref: string, text: string) {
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
    return JSON.stringify([r.effectiveDate, r.postedDate, r.action.replace(/^CA /, ''), r.symbol?.toUpperCase() ?? '', r.amountCents]);
}

// Writes one import (Schwab CSV, IBKR Flex pull or uploaded IBKR XML) into the ledger. Rows already there (same
// sourceRef: Schwab's row hash, IBKR's tradeID / transactionID) are skipped, so importing twice adds nothing.
type ImportInput = {
    account: LedgerAccount; source: 'schwab_csv' | 'ibkr_flex'; fileName: string; text: string;
    review?: CreditResponse;
    accountScopeDigest?: string;
    statement?: Parameters<typeof writeStatement>[3];
    rows: (FillRow | CashFlowRow)[]; warnings: string[];
};

type EconomicRow = FillRow | CashFlowRow | IFill | ICashFlow;
// One definition for a repeat within a file, across exports and after a
// duplicate-key race. Descriptions may change without changing economics.
function economicKey(r: EconomicRow, reinvestment?: boolean) {
    return JSON.stringify([r.action, r.symbol, r.effectiveDate, r.postedDate, r.amountCents,
        ...('qty' in r ? ['fill', r.qty, r.price, r.feesCents, reinvestment ?? !!r.reinvestment, r.brokerOrderId] : ['cash', r.type])]);
}

export async function writeImport(userId: string, input: ImportInput): Promise<{ added: number; skipped: number; updated?: number }> {
    const db = await connectToDatabase();
    const run = async () => {
        try {
            return await writeBatch(userId, input);
        } catch (error) {
            if (error instanceof FlexConflict) await quarantine(userId, input.account, error.ref, input.text);
            if (error instanceof CreditReview) {
                await ledgerImportModel(db).updateOne({ userId, account: input.account, source: input.source,
                    fileSha256: digest(input.text), state: 'failed', creditReview: error.token },
                { $setOnInsert: { added: 0, skipped: 0, warnings: [] } }, { upsert: true });
            }
            throw error;
        }
    };
    if (input.source !== 'schwab_csv' && !await ledgerImportModel(db).exists({
        userId, account: input.account, state: 'failed', review: { $exists: true },
    })) return ledgerWrite(db, userId, input.account, run);
    // Serialize the overlap check and write. Two simultaneous exports with
    // different descriptions must not both see an empty account.
    for (let retry = 0; ; retry++) {
        try {
            return await ledgerWrite(db, userId, input.account, run, await ledgerVersion(db, userId, input.account));
        } catch (error) {
            if (!(error instanceof LedgerChanged) || retry >= 60) throw error;
            await new Promise(resolve => setTimeout(resolve, 25));
        }
    }
}

async function writeBatch(userId: string, input: ImportInput) {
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
    const old = { userId, account: input.account, source: 'schwab_csv' as const, sourceRef: /(?:^|:)schwab:(?:v2:)?[a-f0-9]{32}#\d+$/,
        effectiveDate: { $in: [...new Set(input.rows.map(r => r.effectiveDate))] } };
    const where = csv ? { $or: [match, old] } : match;
    const Imports = ledgerImportModel(db);
    const [storedFills, storedFlows, aliases] = await Promise.all([
        Fill.find(where).lean(), CashFlow.find(csv ? { $or: [match, { userId, account: input.account,
            source: input.source, effectiveDate: old.effectiveDate }] } : where).sort({ _id: 1 }).lean(),
        csv ? Imports.find({ userId, account: input.account, source: input.source, state: 'complete',
            'creditDecisions.incoming': { $in: refs } }, { creditDecisions: 1 }).lean() : [],
    ]);
    const holds = await Imports.find({ userId, account: input.account, source: input.source, state: 'failed',
        review: { $exists: true } }).sort({ _id: 1 }).lean();
    const unmatched = new Set(holds.flatMap(h => h.review?.keys ?? []));
    if (csv) {
        const inputRefs = new Set(input.rows.map(r => r.sourceRef));
        const legacy = new Map<string, (typeof storedFills[number] | typeof storedFlows[number])[]>();
        for (const r of [...storedFills, ...storedFlows]) {
            if (inputRefs.has(canonical(r.sourceRef))) continue;
            const key = identity(r);
            const group = legacy.get(key) ?? [];
            group.push(r);
            legacy.set(key, group);
        }
        const existingRefs = new Set([...storedFills, ...storedFlows].map(r => canonical(r.sourceRef)));
        for (const row of input.rows) {
            if (existingRefs.has(row.sourceRef)) continue;
            const group = legacy.get(identity(row));
            if (!group?.length) continue;
            const i = group.findIndex(r => r.description === row.description && (row.kind === 'fill'
                ? 'qty' in r && r.qty === row.qty && r.price === row.price && r.feesCents === row.feesCents
                : !('qty' in r)));
            if (i < 0 && group.some(r => ('qty' in r) !== (row.kind === 'fill'))) throw new ClassificationConflict();
            if (i >= 0) row.sourceRef = canonical(group.splice(i, 1)[0].sourceRef);
        }
    }
    const remembered = new Map(aliases.flatMap(a => (a.creditDecisions ?? []).filter(d => d.choice === 'same')
        .map(d => [d.incoming, d.prior] as const)));
    const batchDigest = (matched?: Map<string, string>) => digest(JSON.stringify(input.rows.map(row =>
        JSON.stringify([matched?.get(row.sourceRef) ?? row.sourceRef, economicKey(row)])).sort()));
    // Only a complete previously booked export with an execution can
    // corroborate a label-only change. A subset still needs review.
    if (csv && !holds.length && input.rows.length > 1 && input.rows.some(row => row.kind === 'fill')) {
        const available = new Map<string, string[]>();
        const used = new Set(input.rows.map(r => r.sourceRef));
        const known = new Set([...storedFills, ...storedFlows].map(f => canonical(f.sourceRef)));
        for (const f of [...storedFills, ...storedFlows]) {
            const ref = canonical(f.sourceRef);
            if (used.has(ref)) continue;
            const key = economicKey(f);
            const group = available.get(key) ?? [];
            group.push(ref);
            available.set(key, group);
        }
        const replacements = new Map<string, string>();
        for (const row of input.rows) {
            if (known.has(row.sourceRef) || remembered.has(row.sourceRef)) continue;
            const prior = available.get(economicKey(row))?.pop();
            if (prior) replacements.set(row.sourceRef, prior);
        }
        if (replacements.size && await Imports.exists({ userId, account: input.account, source: input.source,
            state: 'complete', rowsSha256: batchDigest(replacements) })) {
            for (const row of input.rows) row.sourceRef = replacements.get(row.sourceRef) ?? row.sourceRef;
            input.warnings.push('Matched renamed rows to a complete prior export. Check the closing balance.');
        }
    }
    const decisions = csv ? compareCredits(userId, input.account, input.text, input.rows, [...storedFills, ...storedFlows], canonical, remembered, unmatched, input.review) : [];
    const existing = new Set([...storedFills, ...storedFlows].map(r => canonical(r.sourceRef)));
    // Check conflicts inside a single batch as well as against previous
    // imports. An identical repeat is safe to skip, an amendment is not.
    if (!csv) {
        const seen = new Map<string, string>();
        for (const row of input.rows) {
            const fields = JSON.stringify([economicKey(row), row.kind === 'fill' && row.executionTime]);
            if (seen.has(row.sourceRef) && seen.get(row.sourceRef) !== fields) {
                throw new FlexConflict(row.sourceRef);
            }
            seen.set(row.sourceRef, fields);
        }
    }
    const oldFills = new Map(storedFills.map(r => [canonical(r.sourceRef), r]));
    const oldFlows = new Map(storedFlows.map(r => [canonical(r.sourceRef), r]));
    const reclassify = new Map<string, CashFlowRow['type']>();
    const tags: string[] = [];
    const times = new Map<string, string>();
    const transferPrices = new Map<string, number>();
    const tradeTaxes = new Map<string, number>();
    const delayed = new Map<string, { fill: boolean; from: string; to: string }>();
    for (const row of input.rows) {
        const prior = oldFills.get(row.sourceRef) ?? oldFlows.get(row.sourceRef);
        if (csv && prior && !(row.kind === 'fill' && row.reinvestment) && row.action !== SCHWAB_REINVEST_DIVIDEND) {
            if (row.kind === 'cash_flow' && !('qty' in prior)) {
                if (identity(prior) !== identity(row)) throw new ClassificationConflict();
                if (prior.type !== row.type) reclassify.set(prior.sourceRef, row.type);
            } else if (economicKey(prior) !== economicKey(row)) throw new ClassificationConflict();
        }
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
        if (!csv && prior) {
            if (row.kind === 'fill' && 'qty' in prior && row.executionTime) {
                if (prior.executionTime && prior.executionTime !== row.executionTime) throw new FlexConflict(row.sourceRef);
                if (!prior.executionTime) times.set(row.sourceRef, row.executionTime);
            }
            // A broker-confirmed DRIP tag may be added to the exact same trade.
            // Removing it or changing any other economic field needs review.
            const upgrade = row.kind === 'fill' && row.reinvestment ? true : undefined;
            if (prior.account !== input.account || prior.source !== input.source ||
                (oldFills.has(row.sourceRef) && oldFlows.has(row.sourceRef))) throw new FlexConflict(row.sourceRef);
            // A delay of an otherwise identical credit can only reduce buying
            // power. Never move a payment earlier on a stale or amended export.
            if (row.amountCents > 0 && row.postedDate > prior.postedDate &&
                economicKey({ ...prior, postedDate: row.postedDate }) === economicKey(row)) {
                delayed.set(row.sourceRef, { fill: row.kind === 'fill', from: prior.postedDate, to: row.postedDate });
                continue;
            }
            if (economicKey(prior, upgrade) !== economicKey(row)) throw new FlexConflict(row.sourceRef);
            // B-1: a legacy taxed trade stored no tax; the same export now
            // carries it. The parser already validated net = qty x price +
            // fees + tax within its band, and every economic field matches,
            // so recording the tax only explains the booked net.
            if (row.kind === 'fill' && 'qty' in prior && row.taxesCents && prior.taxesCents !== row.taxesCents) {
                tradeTaxes.set(row.sourceRef, row.taxesCents);
            }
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
    const fileSha256 = digest(input.text);
    // A reordered export can repair a torn CSV batch only if every occurrence
    // and its economics match. Legacy batches still require the original file.
    const rowsSha256 = csv ? batchDigest() : undefined;
    const batch = { userId, account: input.account, source: input.source,
        ...(rowsSha256 ? { $or: [{ rowsSha256 }, { rowsSha256: { $exists: false }, fileSha256 }] } : { fileSha256 }) };
    const priorIncomplete = await Imports.find({ ...batch, review: { $exists: false }, state: { $in: ['pending', 'failed'] } }, { _id: 1 }).lean();
    const correctionRefs = csv ? [] : [...refs, ...fresh.flatMap(row =>
        row.kind === 'cash_flow' && row.sourceRef.startsWith('ibkr:cash:') ? [cashReviewRef(row)] : [])];
    const corrections = csv ? [] : await Imports.find({ userId, account: input.account, source: input.source,
        state: 'failed', requiredTradeRef: { $in: correctionRefs } }, { _id: 1 }).lean();
    const claimed = holds.length ? await Imports.find({ userId, account: input.account, source: input.source,
        state: 'recovered', matchedProofs: { $exists: true } }, { matchedProofs: 1 }).lean() : [];
    const resolved = resolveReviews(holds, input.text, input.rows, csv, new Set(claimed.flatMap(c => c.matchedProofs ?? [])));
    const record = await Imports.create({
        userId, account: input.account, source: input.source, fileName: String(input.fileName ?? '').slice(0, 200),
        fileSha256, rowsSha256, accountScopeDigest: input.accountScopeDigest, state: 'pending',
        ...(decisions.length && { creditDecisions: decisions }),
        ...(delayed.size && { settlementChanges: [...delayed].map(([sourceRef, { from, to }]) => ({ sourceRef, from, to })) }),
        added: 0, skipped, warnings: [
            ...(tags.length ? [`Identified ${tags.length} existing dividend reinvestment trade(s); amounts and holdings unchanged.`] : []), ...input.warnings].slice(0, 50),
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
        // Another worker may have passed the preflight simultaneously.
        // Verify which rows actually won, including collisions across collections.
        if (!csv && fresh.length) {
            const filter = { userId, sourceRef: { $in: fresh.map(r => r.sourceRef) } };
            const [trades, movements] = await Promise.all([Fill.find(filter).lean(), CashFlow.find(filter).lean()]);
            const winners = new Map<string, EconomicRow>();
            for (const winner of [...trades, ...movements]) {
                if (winners.has(winner.sourceRef)) throw new FlexConflict(winner.sourceRef);
                winners.set(winner.sourceRef, winner);
            }
            for (const row of fresh) {
                const winner = winners.get(row.sourceRef);
                if (!winner || winner.account !== input.account || winner.source !== input.source ||
                    (row.kind === 'fill' && 'qty' in winner && row.executionTime && winner.executionTime !== row.executionTime) ||
                    economicKey(winner) !== economicKey(row)) throw new FlexConflict(row.sourceRef);
            }
        }
        for (const [sourceRef, { fill, from, to }] of delayed) {
            const filter = { userId, account: input.account, sourceRef, postedDate: { $in: [from, to] }, amountCents: { $gt: 0 } };
            const patch = { $set: { postedDate: to } };
            const result = fill ? await Fill.updateOne(filter, patch) : await CashFlow.updateOne(filter, patch);
            if (!result.matchedCount) throw new FlexConflict(sourceRef);
        }
        for (const [sourceRef, executionTime] of times) {
            const result = await Fill.updateOne({ userId, account: input.account, sourceRef,
                $or: [{ executionTime: { $exists: false } }, { executionTime }] }, { $set: { executionTime } });
            if (!result.matchedCount) throw new FlexConflict(sourceRef);
        }
        for (const [sourceRef, taxesCents] of tradeTaxes) {
            const result = await Fill.updateOne({ userId, account: input.account, sourceRef }, { $set: { taxesCents } });
            if (!result.matchedCount) throw new FlexConflict(sourceRef);
        }
        for (const [sourceRef, price] of transferPrices) {
            const result = await Fill.updateOne({ userId, account: input.account, sourceRef, price: { $in: [0, price] } }, { $set: { price } });
            if (!result.matchedCount) throw new FlexConflict(sourceRef);
        }
        for (const [sourceRef, type] of reclassify) {
            const changed = await CashFlow.updateOne({ userId, account: input.account, source: 'schwab_csv', sourceRef }, { $set: { type } });
            if (!changed.matchedCount) throw new ReinvestmentImportConflict();
        }
        if (tags.length) await Fill.updateMany({ userId, account: input.account, sourceRef: { $in: tags } }, { $set: { reinvestment: true } });
        if (input.statement && input.source === 'ibkr_flex') await writeStatement(userId, input.account, input.source, input.statement, scopeOf(input.text));
        const today = nowInNewYork().date;
        const through = input.statement?.asOf && input.statement.asOf <= today ? input.statement.asOf
            : input.rows.reduce((d, r) => r.effectiveDate <= today && r.effectiveDate > d ? r.effectiveDate : d, '');
        await Imports.updateOne({ _id: record._id }, { $set: { state: 'complete', through, added,
            skipped: input.rows.length - added - reclassify.size, ...(reclassify.size && { reclassified: reclassify.size }) } });
        for (const { hold, matchedProofs } of resolved) {
            await Imports.updateOne({ userId, account: input.account, _id: hold._id, state: 'failed' },
                { $set: { state: 'recovered', ...(matchedProofs.length && { matchedProofs }) } });
        }
        if (corrections.length) await Imports.updateMany({
            userId, account: input.account, _id: { $in: corrections.map(i => i._id) }, state: 'failed',
        }, { $set: { state: 'recovered' } });
        if (priorIncomplete.length) await Imports.updateMany({
            ...batch, _id: { $in: priorIncomplete.map(i => i._id) }, state: { $in: ['pending', 'failed'] },
        }, { $set: { state: 'recovered' } });
        return { added, skipped: input.rows.length - added - reclassify.size, ...(reclassify.size && { updated: reclassify.size }) };
    } catch (error) {
        await Imports.updateOne({ _id: record._id, state: 'pending' }, { $set: { state: 'failed', ...(error instanceof FlexConflict && { requiredTradeRef: error.ref }) } }).catch(() => undefined);
        throw error;
    }
}

/** What the broker shows at a date, to reconcile against: IBKR's Open Positions and Cash Report. */
export async function writeStatement(userId: string, account: LedgerAccount, source: 'manual' | 'ibkr_flex', s: { asOf: string; positions: Record<string, number>; cashCents: number | null; settledCashCents?: number; positionsComplete?: boolean; marks?: Record<string, number> }, reviewScope?: string) {
    const db = await connectToDatabase();
    await ledgerStatementModel(db).updateOne(
        { userId, account, source, asOf: s.asOf },
        { $set: {
            positions: Object.entries(s.positions).map(([symbol, qty]) => (s.marks?.[symbol] ? { symbol, qty, markPrice: s.marks[symbol] } : { symbol, qty })),
            receivedAt: new Date(), reviewScope,
            positionsComplete: s.positionsComplete !== false, cashCents: s.cashCents,
            // A re-export may omit the optional settled field. Never erase prior evidence.
            ...(s.settledCashCents != null && { settledCashCents: s.settledCashCents }),
        }, $setOnInsert: { createdAt: new Date() } },
        { upsert: true },
    );
}
