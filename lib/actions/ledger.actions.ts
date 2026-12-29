'use server';

import { LedgerChanged, ledgerVersion, checkLedgerVersion, ledgerWrite } from '@/lib/ledger/revision';
import { createHash } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import {
    actionRuleModel, cashFlowModel, fillModel, ledgerImportModel, ledgerStatementModel,
} from '@/database/models/ledger.model';
import { requireUserId, requireUserIdForRead } from '@/lib/better-auth/auth';
import { parseSchwabCsv, type ActionRules } from '@/lib/ledger/schwab-csv';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { deriveHoldings, type Holdings, type ReconcileResult } from '@/lib/ledger/derive';
import { marketDailyBarModel } from '@/database/models/market-daily-bar.model';
import { markGaps, reconcileAt, reconcileHistory, reconciledThisMonth, HISTORY_ROWS, type HistoryRow, type MarkGap, type StatementRecord } from '@/lib/ledger/reconcile-history';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { isCashFlowType, isLedgerAccount, type FillRow, type CashFlowRow, type LedgerAccount } from '@/lib/ledger/types';
import { orderedEntries, transferValue } from '@/lib/ledger/value';
import { parseCents, productCents } from '@/lib/ledger/money';
import { SCHWAB_REINVEST_DIVIDEND, SCHWAB_REINVEST_SHARES } from '@/lib/ledger/reinvestment';
import { settlementEvidence } from '@/lib/ledger/settlement-evidence';
import { CreditReview, type CreditCandidate, type CreditResponse } from '@/lib/ledger/credit-review';
import { activeTrades, amountIssue, replacementFor } from '@/lib/ledger/trade-review';
import { holdRejectedImport } from '@/lib/ledger/import-review';
import { ClassificationConflict, ReinvestmentImportConflict, writeImport } from '@/lib/ledger/store';
import { getAllPortfolios, getPortfolios } from '@/lib/portfolio';
import { legacyImportFilter, type Portfolio } from '@/lib/portfolio-rules';

// Errors are codes; the page shows them in the viewer's language (LedgerPage.errors.*).
export type LedgerError =
    | 'tooLarge' | 'reinvestmentConflict' | 'noHeader' | 'badRows' | 'invalid' | 'notFound' | 'failed' | 'noPortfolio' | 'choosePortfolio';

export type LedgerEntry =
    | (Omit<FillRow, 'account'> & { id: string })
    | (Omit<CashFlowRow, 'account'> & { id: string });

export type LedgerView = {
    account: LedgerAccount;
    /** R60: the Portfolio this ledger is (name, source, role) */
    portfolio: Portfolio;
    holdings: Holdings;
    entries: LedgerEntry[];               // current snapshot, newest first
    incompleteImport?: boolean;
    tradeReview?: { version: number; rows: {
        id: string; date: string; symbol: string; qty: number; price: number; amount: number;
        candidates: { id: string; amount: number; qty: number; price: number }[];
    }[] };
    missingBasis?: string[];
    receivableCents?: number;
    pendingEntries?: LedgerEntry[];        // still visible in history and export
    lastImport: { at: string; fileName: string; added: number; skipped: number; warnings: string[] } | null;
    statement: Omit<StatementRecord, 'marks'> | null;
    estimatedCost?: string[];
    reviewItems?: { id: string; date: string; ref: string; through?: string }[];
    reconcile: ReconcileResult | null;
    /** R41: the last 12 reconciliations, newest first; statement prices off the stored close; this month's status */
    history: HistoryRow[];
    markGaps: MarkGap[];
    reconciledThisMonth: boolean;
    rules: { action: string; type: ActionRules[string] }[];
};

const MAX_FILE_BYTES = 2_000_000;
const revalidate = () => { revalidatePath('/ledger'); revalidatePath('/profile'); revalidatePath('/plan'); revalidatePath('/performance'); };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;

async function loadEntries(userId: string, account: LedgerAccount) {
    const db = await connectToDatabase();
    const [fills, flows] = await Promise.all([
        fillModel(db).find({ userId, account }).lean(),
        cashFlowModel(db).find({ userId, account }).lean(),
    ]);
    const blocked = await ledgerImportModel(db).find({ userId, account, state: { $in: ['pending', 'failed'] } }, { _id: 1, 'review.scope': 1, 'review.amountThrough': 1, createdAt: 1, fileSha256: 1 }).lean();
    const ids = new Set(blocked.map(row => String(row._id)));
    const visible = (row: { importId?: string }) => !row.importId || !ids.has(row.importId);
    const reviewItems = blocked.filter(i => i.review?.scope).map(i => ({
        id: String(i._id), date: nowInNewYork(new Date(i.createdAt)).date, ref: i.fileSha256.slice(0, 10), through: i.review?.amountThrough,
    }));
    const excluded = new Set(fills.flatMap(f => f.reviewedTrade?.replacement ? [f.reviewedTrade.replacement] : []));
    const active = fills.filter(f => visible(f) && f.reviewedTrade?.status !== 'superseded');
    const disputes = active.filter(amountIssue);
    const usable = active.filter(f => !amountIssue(f));
    const candidates = usable.filter(f => !excluded.has(String(f._id)));
    return { db, reviewItems, disputes, candidates, fills: usable, flows: flows.filter(visible), incompleteImport: ids.size > 0 || disputes.length > 0 };
}

/** R60: the user's Portfolio by id (archived ones too, so their records can still be read), else the ETF one, else the first. */
async function resolvePortfolio(userId: string, account?: string): Promise<Portfolio | null> {
    const all = await getAllPortfolios(userId);
    return (isLedgerAccount(account) ? all.find((p) => p.id === account) : undefined)
        ?? all.find((p) => p.role === 'etf' && !p.archivedAt) ?? all.find((p) => !p.archivedAt) ?? null;
}

// One account's ledger (R10): accounts are never mixed. Holdings, cash, value and reconciliation are worked out per
// Portfolio (R60); a page that shows several adds them up.
export async function getLedger(account?: LedgerAccount): Promise<LedgerView> {
    const userId = await requireUserIdForRead();
    const portfolio = await resolvePortfolio(userId, account);
    if (!portfolio) throw new Error('No portfolio');
    return readLedger(userId, portfolio);
}

/** R60: every Portfolio in use, each with its own ledger, in display order (the ledger page, the Overview). */
export async function getLedgers(): Promise<LedgerView[]> {
    const userId = await requireUserIdForRead();
    return Promise.all((await getPortfolios(userId)).map((p) => readLedger(userId, p)));
}

async function readLedger(userId: string, portfolio: Portfolio): Promise<LedgerView> {
    // A dashboard refresh often overlaps a just-completed import. Retry the
    // complete view once. Never combine rows from two attempts.
    try {
        return await readLedgerSnapshot(userId, portfolio);
    } catch (error) {
        if (!(error instanceof LedgerChanged)) throw error;
        await new Promise(resolve => setTimeout(resolve, 100));
        return readLedgerSnapshot(userId, portfolio);
    }
}

async function readLedgerSnapshot(userId: string, portfolio: Portfolio): Promise<LedgerView> {
    const account = portfolio.id;
    const version = await ledgerVersion(await connectToDatabase(), userId, account);
    const { db, fills, flows, incompleteImport, reviewItems, disputes, candidates } = await loadEntries(userId, account);
    // Imports saved before R10 carry no account: they were all Schwab CSV files (the migrated ETF Portfolio's)
    const importFilter = { userId, ...legacyImportFilter(account) };
    const [lastImport, statements, rules] = await Promise.all([
        ledgerImportModel(db).findOne({ ...importFilter, state: { $nin: ['pending', 'failed', 'recovered'] } }).sort({ createdAt: -1 }).lean(),
        ledgerStatementModel(db).find({ userId, account }).sort({ asOf: -1, createdAt: -1 }).limit(HISTORY_ROWS).lean(),
        actionRuleModel(db).find({ userId, action: portfolio.source === 'ibkr_flex' ? /^ibkr:/ : { $not: /^ibkr:/ } }).sort({ action: 1 }).lean(),
    ]);
    const today = nowInNewYork().date;
    const closing = statements.find(s => s.asOf <= today);
    const settlement = closing ? await settlementEvidence(db, userId, account, closing) : {};
    await checkLedgerVersion(db, userId, account, version);
    const entries: LedgerEntry[] = [
        ...fills.map((f) => ({
            id: String(f._id), kind: 'fill' as const, postedDate: f.postedDate, effectiveDate: f.effectiveDate, symbol: f.symbol,
            qty: f.qty, price: f.price, executionTime: f.executionTime, feesCents: f.feesCents, amountCents: f.amountCents, action: f.action,
            description: f.description, sourceRef: f.sourceRef, source: f.source, reinvestment: f.reinvestment,
        })),
        ...flows.map((c) => ({
            id: String(c._id), kind: 'cash_flow' as const, postedDate: c.postedDate, effectiveDate: c.effectiveDate, type: c.type,
            symbol: c.symbol, amountCents: c.amountCents, action: c.action, description: c.description,
            sourceRef: c.sourceRef, source: c.source,
        })),
    ].sort((a, b) => (a.postedDate < b.postedDate ? 1 : a.postedDate > b.postedDate ? -1 : 0));
    const current: LedgerEntry[] = [];
    const pendingEntries: LedgerEntry[] = [];
    for (const row of entries) {
        const unposted = row.amountCents > 0 && row.postedDate > today;
        const pending = row.effectiveDate > today || (unposted && row.kind === 'cash_flow');
        if (!pending && unposted && row.kind === 'fill') row.unsettled = true;
        (pending ? pendingEntries : current).push(row);
    }
    const holdings = deriveHoldings(current);
    const receivableCents = current.reduce((n, r) => n + (r.kind === 'fill' && r.unsettled ? r.amountCents : 0), 0);
    const quantities = new Map<string, number>();
    const missing = new Set<string>();
    const { sorted, estimatedCost } = orderedEntries(current);
    for (const row of sorted) {
        if (row.kind !== 'fill') continue;
        const qty = (quantities.get(row.symbol) ?? 0) + row.qty;
        if (qty < -1e-8 || (row.qty > 0 && transferValue(row) === null)) missing.add(row.symbol);
        quantities.set(row.symbol, qty);
    }
    const missingBasis = [...missing];
    const records: StatementRecord[] = statements.map((s) => ({
        asOf: s.asOf,
        createdAt: new Date(s.createdAt).toISOString(),
        positions: Object.fromEntries(s.positions.map((p) => [p.symbol, p.qty])),
        cashCents: s.cashCents, source: s.source, settledCashCents: s.settledCashCents, ...(s === closing && settlement), positionsComplete: s.positionsComplete,
        marks: Object.fromEntries(s.positions.filter((p) => typeof p.markPrice === 'number' && p.markPrice > 0).map((p) => [p.symbol, p.markPrice!])),
    }));
    const latest = records.find(row => row.asOf <= today) ?? null;
    const stmt = latest && { asOf: latest.asOf, positions: latest.positions, cashCents: latest.cashCents, createdAt: latest.createdAt,
        source: latest.source, ...settlement, positionsComplete: latest.positionsComplete };
    // The statement's prices against the stored close of its date (or the session before), never a fetch
    const closes: Record<string, number> = {};
    if (latest && Object.keys(latest.marks).length) {
        const Bars = marketDailyBarModel(db);
        await Promise.all(Object.keys(latest.marks).map(async (symbol) => {
            const bar = await Bars.findOne({ symbol, date: { $lte: latest.asOf } }, { _id: 0, close: 1 }).sort({ date: -1 }).lean();
            if (bar?.close) closes[symbol] = bar.close;
        }));
    }
    const reconcile = stmt && !incompleteImport ? reconcileAt(entries, stmt) : null;
    return {
        account,
        portfolio,
        holdings,
        ...(incompleteImport && { incompleteImport }),
        ...(disputes.length && { tradeReview: { version, rows: disputes.map(f => ({
            id: String(f._id), date: f.effectiveDate, symbol: f.symbol, qty: f.qty, price: f.price, amount: f.amountCents,
            candidates: candidates.filter(c => replacementFor(f, c)).map(c => ({
                id: String(c._id), amount: c.amountCents, qty: c.qty, price: c.price,
            })),
        })) } }),
        ...(reviewItems.length && { reviewItems }),
        ...(estimatedCost.length && { estimatedCost }),
        ...(missingBasis.length && { missingBasis }),
        ...(receivableCents && { receivableCents }),
        entries: current,
        ...(pendingEntries.length ? { pendingEntries } : {}),
        lastImport: lastImport && {
            at: new Date(lastImport.createdAt).toISOString(), fileName: lastImport.fileName,
            added: lastImport.added, skipped: lastImport.skipped, warnings: lastImport.warnings,
        },
        statement: stmt,
        reconcile,
        history: reconcileHistory(records, entries),
        markGaps: latest ? markGaps(latest.marks, (sym) => closes[sym] ?? null) : [],
        reconciledThisMonth: !!(reconcile?.ok && stmt && stmt.asOf <= nowInNewYork().date && reconciledThisMonth([stmt.asOf], nowInNewYork().date)),
        rules: rules.map((r) => ({ action: r.action, type: r.type })),
    };
}

// For the Profile card: when the last import happened and whether the ledger matched the latest statement.
export async function getLedgerSummary(): Promise<{ lastImportAt: string | null; reconciled: boolean | null; lastReconciledAsOf: string | null; account?: string }> {
    try {
        // R60: the CSV-imported Portfolio's (the ETF one when several)
        const userId = await requireUserIdForRead();
        const list = await getPortfolios(userId);
        const csv = list.find((p) => p.source === 'schwab_csv' && p.role === 'etf') ?? list.find((p) => p.source === 'schwab_csv') ?? list[0];
        if (!csv) return { lastImportAt: null, reconciled: null, lastReconciledAsOf: null };
        const view = await readLedger(userId, csv);
        return { lastImportAt: view.lastImport?.at ?? null, reconciled: view.reconcile ? view.reconcile.ok : null, lastReconciledAsOf: view.statement?.asOf ?? null, account: csv.id };
    } catch {
        return { lastImportAt: null, reconciled: null, lastReconciledAsOf: null };
    }
}

export type ImportResult =
    | { ok: true; added: number; skipped: number; updated?: number; warnings: string[] }
    | { ok: false; error: LedgerError; problems?: { line: number; problem: string }[] }
    | { ok: false; error: 'creditReview'; token: string; candidates: CreditCandidate[] }
    | { ok: false; error: 'unknownActions'; unknown: { action: string; count: number; example: string }[] };

/** R60: a CSV goes to the Schwab-CSV Portfolio chosen; with only one, to that one. */
async function csvTarget(userId: string, portfolioId?: string): Promise<Portfolio | LedgerError> {
    const list = (await getPortfolios(userId)).filter((p) => p.source === 'schwab_csv');
    if (portfolioId) return list.find((p) => p.id === portfolioId) ?? 'noPortfolio';
    if (list.length === 1) return list[0];
    return list.length ? 'choosePortfolio' : 'noPortfolio';
}

/** R60: manual rows and statements go to a Portfolio of the user that is in use; default the ETF one. */
async function writeTarget(userId: string, account?: string): Promise<Portfolio | null> {
    const list = await getPortfolios(userId);
    if (account !== undefined && account !== '') return list.find((p) => p.id === account) ?? null;
    return list.find((p) => p.role === 'etf') ?? list[0] ?? null;
}

export async function importSchwabCsv(fileName: string, text: string, portfolioId?: string, review?: CreditResponse): Promise<ImportResult> {
    const userId = await requireUserId();
    if (typeof text !== 'string' || text.length > MAX_FILE_BYTES) return { ok: false, error: 'tooLarge' };
    const target = await csvTarget(userId, typeof portfolioId === 'string' ? portfolioId : undefined);
    if (typeof target === 'string') return { ok: false, error: target };
    try {
        const db = await connectToDatabase();
        const rules: ActionRules = Object.fromEntries(
            (await actionRuleModel(db).find({ userId }).lean()).map((r) => [r.action, r.type]),
        );
        const raw = parseSchwabCsv(text, rules);
        const parsed = raw.ok && raw.amountConflicts?.length
            ? { ok: false, reason: 'bad-rows', problems: raw.amountConflicts } as const
            : raw;
        if (!parsed.ok) {
            if (parsed.reason !== 'no-header') {
                await holdRejectedImport(userId, target.id, 'schwab_csv', text,
                    new Set(parsed.reason === 'bad-rows' ? parsed.problems.map(p => p.line) : parsed.invalidLines), raw.ok && !!raw.amountConflicts?.length);
                revalidate();
            }
            if (parsed.reason === 'unknown-actions') return { ok: false, error: 'unknownActions', unknown: parsed.unknown };
            if (parsed.reason === 'bad-rows') return { ok: false, error: 'badRows', problems: parsed.problems.slice(0, 20) };
            return { ok: false, error: 'noHeader' };
        }
        const { added, skipped, updated } = await writeImport(userId, { account: target.id, source: 'schwab_csv', fileName, text, review, rows: parsed.rows, warnings: parsed.warnings });
        revalidate();
        return { ok: true, added, skipped, ...(updated && { updated }), warnings: parsed.warnings };
    } catch (e) {
        if (e instanceof CreditReview) {
            revalidate();
            return { ok: false, error: 'creditReview', token: e.token, candidates: e.candidates };
        }
        if (e instanceof ClassificationConflict) {
            await holdRejectedImport(userId, target.id, 'schwab_csv', text);
            revalidate();
        }
        if (e instanceof ReinvestmentImportConflict) return { ok: false, error: 'reinvestmentConflict' };
        console.error('Ledger import failed:', e instanceof Error ? e.message : e);
        return { ok: false, error: 'failed' };
    }
}

export async function setActionRule(action: string, type: string): Promise<{ ok: true } | { ok: false; error: LedgerError }> {
    const userId = await requireUserId();
    const clean = String(action ?? '').trim().slice(0, 80);
    if (!clean || (!isCashFlowType(type) && (clean.startsWith('ibkr:') || !['buy', 'sell', 'share_adjustment'].includes(type))) || ['Buy', 'Sell', SCHWAB_REINVEST_SHARES, SCHWAB_REINVEST_DIVIDEND].includes(clean)) return { ok: false, error: 'invalid' };
    const db = await connectToDatabase();
    await actionRuleModel(db).updateOne({ userId, action: clean }, { $set: { type } }, { upsert: true });
    revalidate();
    return { ok: true };
}

export async function deleteActionRule(action: string): Promise<{ ok: true }> {
    const userId = await requireUserId();
    await actionRuleModel(await connectToDatabase()).deleteOne({ userId, action: String(action ?? '') });
    revalidate();
    return { ok: true };
}

export type ManualFillInput = { date: string; symbol: string; qty: number; price: number; fees: string; note?: string; account?: string; reinvestment?: boolean };
export type ManualCashFlowInput = { date: string; type: string; amount: string; symbol?: string; note?: string; account?: string };

function validManualDate(date: string) {
    if (typeof date !== 'string' || !DATE.test(date) || date > nowInNewYork().date) return false;
    const day = new Date(date + 'T00:00:00Z');
    return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date;
}

const manualRef = () => `manual:${createHash('sha256').update(`${Date.now()}:${Math.random()}`).digest('hex').slice(0, 24)}`;

// A manual sell is a negative quantity, and must say why (requirements §5, §8.5).
export async function addManualFill(input: ManualFillInput): Promise<{ ok: true } | { ok: false; error: LedgerError }> {
    const userId = await requireUserId();
    const symbol = String(input?.symbol ?? '').trim().toUpperCase();
    const qty = Number(input?.qty);
    const price = Number(input?.price);
    const feesCents = input?.fees ? parseCents(input.fees) : 0;
    const note = String(input?.note ?? '').trim().slice(0, 500);
    if (!validManualDate(input?.date) || !SYMBOL.test(symbol) || !Number.isFinite(qty) || qty === 0
        || !Number.isFinite(price) || price <= 0 || feesCents === null || (qty < 0 && !note) || (input.reinvestment !== undefined && typeof input.reinvestment !== 'boolean') || (input.reinvestment && qty <= 0)) {
        return { ok: false, error: 'invalid' };
    }
    const amountCents = -productCents(qty, price) - Math.abs(feesCents);
    if (!Number.isSafeInteger(amountCents) || (qty > 0 ? amountCents >= 0 : amountCents <= 0)) return { ok: false, error: 'invalid' };
    const target = await writeTarget(userId, input?.account);
    if (!target) return { ok: false, error: 'noPortfolio' };
    const db = await connectToDatabase();
    // MongoDB standalone cannot transact across documents. An atomic unique
    // key serializes the read/check/write across workers, including backdates.
    const locks = db.connection.db!.collection<{ _id: string; owner: string; until: Date }>('manual_fill_locks');
    const key = JSON.stringify([userId, target.id, symbol]);
    const owner = manualRef();
    const until = new Date(Date.now() + 120_000);
    try {
        await locks.updateOne({ _id: key, until: { $lte: new Date() } }, { $set: { owner, until } }, { upsert: true });
    } catch (e) {
        if ((e as { code?: number }).code === 11000) return { ok: false, error: 'failed' };
        throw e;
    }
    try {
        if (qty < 0) {
            const rows = await fillModel(db).find({ userId, account: target.id, ...activeTrades, symbol }, { effectiveDate: 1, qty: 1 }).lean();
            const byDay = new Map<string, number>([[input.date, qty]]);
            for (const r of rows) byDay.set(r.effectiveDate, (byDay.get(r.effectiveDate) ?? 0) + r.qty);
            let held = 0;
            for (const date of [...byDay.keys()].sort()) {
                held += byDay.get(date)!;
                if (held < -1e-8) return { ok: false, error: 'invalid' };
            }
        }
        if (Date.now() >= until.getTime()) return { ok: false, error: 'failed' };
        await ledgerWrite(db, userId, target.id, async () => fillModel(db).create({
            userId, account: target.id, postedDate: input.date, effectiveDate: input.date, symbol, qty, price,
            feesCents: Math.abs(feesCents), amountCents, action: qty > 0 ? 'Buy' : 'Sell', description: '', ...(input.reinvestment ? { reinvestment: true } : {}),
            sourceRef: manualRef(), source: 'manual', note: note || undefined,
        }));
    } finally {
        await locks.deleteOne({ _id: key, owner });
    }
    revalidate();
    return { ok: true };
}

export async function addManualCashFlow(input: ManualCashFlowInput): Promise<{ ok: true } | { ok: false; error: LedgerError }> {
    const userId = await requireUserId();
    const amountCents = parseCents(input?.amount);
    const symbol = String(input?.symbol ?? '').trim().toUpperCase();
    if (!validManualDate(input?.date) || !isCashFlowType(input?.type) || amountCents === null || amountCents === 0
        || (symbol && !SYMBOL.test(symbol))) {
        return { ok: false, error: 'invalid' };
    }
    const target = await writeTarget(userId, input?.account);
    if (!target) return { ok: false, error: 'noPortfolio' };
    const db = await connectToDatabase();
    const type = input.type;
    await ledgerWrite(db, userId, target.id, async () => cashFlowModel(db).create({
        userId, account: target.id, postedDate: input.date, effectiveDate: input.date, type, symbol,
        amountCents, action: '', description: '', sourceRef: manualRef(), source: 'manual',
        note: String(input?.note ?? '').trim().slice(0, 500) || undefined,
    }));
    revalidate();
    return { ok: true };
}

// Only manual rows can be deleted: imported ones come back from the broker's file anyway.
export async function deleteManualEntry(kind: 'fill' | 'cash_flow', id: string): Promise<{ ok: true } | { ok: false; error: LedgerError }> {
    const userId = await requireUserId();
    if ((kind !== 'fill' && kind !== 'cash_flow') || typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)) return { ok: false, error: 'notFound' };
    const db = await connectToDatabase();
    const m = kind === 'fill' ? fillModel(db) : cashFlowModel(db);
    const filter = { _id: id, userId, source: 'manual' as const };
    const collection = m as ReturnType<typeof fillModel>;
    const row = await collection.findOne(filter, { account: 1 }).lean();
    if (!row) return { ok: false, error: 'notFound' };
    const res = await ledgerWrite(db, userId, row.account, async () => collection.deleteOne(filter));
    if (res.deletedCount && kind === 'fill') await behaviorEventModel(db).deleteMany({ userId, type: 'off_plan_fill', ref: id.toLowerCase() });
    if (!res.deletedCount) return { ok: false, error: 'notFound' };
    revalidate();
    return { ok: true };
}

export type StatementInput = { asOf: string; cash: string; positions: { symbol: string; qty: string }[]; account?: string };

// What the broker shows (Schwab's Positions page or a monthly statement): the ledger is checked against the latest one.
export async function saveStatement(input: StatementInput): Promise<{ ok: true } | { ok: false; error: LedgerError }> {
    const userId = await requireUserId();
    const cashCents = parseCents(input?.cash);
    const positions = (Array.isArray(input?.positions) ? input.positions : [])
        .map((p) => ({ symbol: String(p?.symbol ?? '').trim().toUpperCase(), qty: Number(String(p?.qty ?? '').trim()) }))
        .filter((p) => p.symbol || String(p.qty) !== '0');
    if (!validManualDate(input?.asOf) || new Set(positions.map(p => p.symbol)).size !== positions.length || cashCents === null || positions.length > 50
        || positions.some((p) => !SYMBOL.test(p.symbol) || !Number.isFinite(p.qty) || p.qty < 0)) {
        return { ok: false, error: 'invalid' };
    }
    // R60: a typed statement is for a Portfolio whose data is not pulled (an IBKR Flex one gets its statement from IBKR)
    const target = await writeTarget(userId, input?.account);
    if (!target || target.source === 'ibkr_flex') return { ok: false, error: 'noPortfolio' };
    const db = await connectToDatabase();
    await ledgerWrite(db, userId, target.id, async () => ledgerStatementModel(db).create({
        userId, account: target.id, asOf: input.asOf, cashCents, positions: positions.filter((p) => p.qty > 0),
    }));
    revalidate();
    return { ok: true };
}

// Explicit review for an unidentifiable row. This cannot waive a statement
// difference, dismiss a torn write, or change any broker transaction.
export async function confirmImportReview(account: string, id: string): Promise<boolean> {
    const userId = await requireUserId();
    if (!isLedgerAccount(account) || typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)) return false;
    const target = await writeTarget(userId, account);
    if (!target) return false;
    const db = await connectToDatabase();
    const version = await ledgerVersion(db, userId, account);
    const scope = { userId, account };
    const Imports = ledgerImportModel(db);
    const hold = await Imports.findOne({ ...scope, _id: id, state: 'failed', 'review.scope': { $exists: true } }).lean();
    if (!hold?.review || hold.source !== target.source) return false;
    const now = nowInNewYork().date;
    const stmt = await ledgerStatementModel(db).findOne({ ...scope, asOf: { $lte: now } }).sort({ asOf: -1, createdAt: -1 }).lean();
    if (!stmt || (hold.review.amountThrough && stmt.asOf < hold.review.amountThrough) || stmt.asOf < nowInNewYork(new Date(hold.createdAt)).date ||
        (stmt.receivedAt ?? stmt.createdAt) < hold.createdAt || (stmt.reviewScope ?? 'csv') !== hold.review.scope ||
        (hold.source === 'ibkr_flex' && stmt.settledCashCents == null)) return false;
    if (await Imports.exists({ ...scope, state: { $in: ['pending', 'failed'] }, review: { $exists: false } })) return false;
    const { fills, flows } = await loadEntries(userId, account);
    const result = reconcileAt([
        ...fills.map(f => ({ ...f, kind: 'fill' as const })),
        ...flows.map(f => ({ ...f, kind: 'cash_flow' as const })),
    ], { ...stmt, positions: Object.fromEntries(stmt.positions.map(p => [p.symbol, p.qty])) });
    if (!result.ok) return false;
    const update = await ledgerWrite(db, userId, account, () => Imports.updateOne(
        { ...scope, _id: id, state: 'failed' }, { $set: { state: 'recovered', reviewedAt: new Date() } },
    ), version);
    revalidate();
    return update.modifiedCount === 1;
}

// Never guess whether a second CSV row is a correction or a legitimate twin.
// The original remains immutable financial evidence, including after reimports.
export async function reviewSchwabTrades(account: string, expected: number,
    choices: { id: string; replacement: string }[]): Promise<boolean> {
    const userId = await requireUserId();
    if (!isLedgerAccount(account) || !Number.isSafeInteger(expected) || !Array.isArray(choices) ||
        !choices.length || choices.some(x => typeof x?.id !== 'string' || typeof x.replacement !== 'string')) return false;
    const target = await writeTarget(userId, account);
    if (target?.source !== 'schwab_csv') return false;
    const db = await connectToDatabase();
    try {
        if (await ledgerVersion(db, userId, account) !== expected) return false;
        const { fills, flows, disputes, candidates } = await loadEntries(userId, account);
        const scope = { userId, account };
        if (disputes.length !== choices.length ||
            await ledgerImportModel(db).exists({ ...scope, state: { $in: ['pending', 'failed'] }, review: { $exists: false } })) return false;
        const stmt = await ledgerStatementModel(db).findOne({ ...scope, asOf: { $lte: nowInNewYork().date } })
            .sort({ asOf: -1, createdAt: -1, _id: -1 }).lean();
        if (!stmt || stmt.source === 'ibkr_flex' || stmt.cashCents == null) return false;
        const covered = (r: typeof fills[number]) => r.effectiveDate <= stmt.asOf && r.postedDate <= stmt.asOf &&
            (!r.createdAt || stmt.createdAt >= r.createdAt);
        const used = new Set<string>();
        const ops: Parameters<ReturnType<typeof fillModel>['bulkWrite']>[0] = [];
        for (const prior of disputes) {
            const choice = choices.find(c => c.id === String(prior._id));
            if (!choice || !covered(prior)) return false;
            const retain = choice.replacement === 'retain';
            if (retain) fills.push(prior);
            else {
                const next = candidates.find(c => String(c._id) === choice.replacement);
                if (!next || used.has(choice.replacement) || !covered(next) || !replacementFor(prior, next)) return false;
                used.add(choice.replacement);
            }
            ops.push({ updateOne: {
                filter: { ...scope, _id: prior._id, reviewedTrade: { $exists: false } },
                update: { $set: { reviewedTrade: { at: new Date(), statement: String(stmt._id),
                    status: retain ? 'retained' as const : 'superseded' as const,
                    ...(!retain && { replacement: choice.replacement }) } } },
            } });
        }
        if (!reconcileAt([...fills.map(f => ({ ...f, kind: 'fill' as const })),
            ...flows.map(f => ({ ...f, kind: 'cash_flow' as const }))], {
            ...stmt, positions: Object.fromEntries(stmt.positions.map(p => [p.symbol, p.qty])),
        }).ok) return false;
        const saved = await ledgerWrite(db, userId, account, () => fillModel(db).bulkWrite(ops), expected);
        revalidate();
        return saved.modifiedCount === ops.length;
    } catch (error) {
        if (error instanceof LedgerChanged) return false;
        throw error;
    }
}
