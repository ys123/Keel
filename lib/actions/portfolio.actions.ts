'use server';

// R60: Profile → Portfolio. Add, rename, change role or source, archive and delete the user's Portfolios. Every change
// is an audit row. The holdings and Cash Position shown come from the ledger, worked out by the same functions as the
// ledger page; nothing here edits a record.

import { ledgerWrite } from '@/lib/ledger/revision';
import { isRolloverMode, validReserve, type RolloverMode } from '@/lib/ledger/rollover';
import { randomBytes } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { visibleEntries } from '@/lib/ledger/visible';
import { connectToDatabase } from '@/database/mongoose';
import { cashFlowModel, fillModel, ledgerImportModel, ledgerStatementModel } from '@/database/models/ledger.model';
import { portfolioModel } from '@/database/models/portfolio.model';
import { ibkrConnectionModel } from '@/database/models/ibkr-connection.model';
import { requireUserId, requireUserIdForRead } from '@/lib/better-auth/auth';
import { recordAudit } from '@/lib/audit';
import { isRateLimited } from '@/lib/rate-limit';
import { getAllPortfolios, markPortfoliosMigrated } from '@/lib/portfolio';
import { ibkrPortfolioId } from '@/lib/ibkr/sync';
import {
    cleanName, isPortfolioRole, legacyImportFilter, isPortfolioSource, roleTaken, sourceLocked,
    type Portfolio, type PortfolioError, type PortfolioRole, type PortfolioSource,
} from '@/lib/portfolio-rules';
import { getLedger, type LedgerView } from '@/lib/actions/ledger.actions';
import { getLedgerPrices } from '@/lib/ledger/prices';
import { isReinvestmentMode, type ReinvestmentMode } from '@/lib/ledger/reinvestment';
import { valueLedger } from '@/lib/ledger/value';

export type PortfolioHolding = { symbol: string; qty: number; avgCost: number | null; firstBuy: string | null; marketValueCents: number | null };
export type PortfolioRow = Portfolio & {
    records: number;
    accountValueCents: number | null;
    cashCents: number;
    totalReturnCents: number | null;
    /** The broker's cash on the latest statement and whether the ledger matched it (null: no statement yet) */
    statementCashCents: number | null;
    statementAsOf?: string;
    reconciled: boolean | null;
    holdings: PortfolioHolding[];
    reinvestedCents?: number;
    reinvestmentCount?: number;
    dividendsNetCents?: number;
    /** An IBKR Flex connection pulls into this Portfolio */
    connected: boolean;
};

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: PortfolioError };

const PATHS = ['/ledger', '/profile', '/dashboard', '/plan', '/performance'];
const revalidate = () => PATHS.forEach((p) => revalidatePath(p));
const newId = () => randomBytes(9).toString('base64url').replace(/[^A-Za-z0-9]/g, '').padEnd(12, '0').slice(0, 12);

async function recordCount(userId: string, account: string): Promise<number> {
    const db = await connectToDatabase();
    const [f, c, s] = await Promise.all([
        fillModel(db).countDocuments({ userId, account }),
        cashFlowModel(db).countDocuments({ userId, account }),
        ledgerStatementModel(db).countDocuments({ userId, account }),
    ]);
    return f + c + s;
}

/** The Portfolio a saved IBKR Flex connection pulls into: the same answer as the pull itself (lib/ibkr/sync.ts), so a
 *  Portfolio that receives the pulls can't be deleted or have its source changed under the connection. */
async function connectedTo(userId: string): Promise<string | null> {
    const db = await connectToDatabase();
    if (!(await ibkrConnectionModel(db).exists({ userId }))) return null;
    return ibkrPortfolioId(userId);
}

function holdingsOf(view: LedgerView, prices: Record<string, number | null>): { value: ReturnType<typeof valueLedger>; rows: PortfolioHolding[] } {
    const value = valueLedger(view.entries, prices);
    const firstBuy = new Map<string, string>();
    for (const e of view.entries) {
        if (e.kind === 'fill' && e.qty > 0 && (!firstBuy.has(e.symbol) || e.effectiveDate < firstBuy.get(e.symbol)!)) firstBuy.set(e.symbol, e.effectiveDate);
    }
    const rows = value.positions.filter((p) => p.qty > 0).map((p) => ({
        symbol: p.symbol, qty: p.qty, avgCost: p.qty > 0 ? p.costCents / 100 / p.qty : null,
        firstBuy: firstBuy.get(p.symbol) ?? null, marketValueCents: p.marketValueCents,
    }));
    return { value, rows };
}

/** Profile → Portfolio: every Portfolio (archived ones too) with its value, Cash Position and holdings. */
export async function getPortfolioTab(): Promise<PortfolioRow[]> {
    const userId = await requireUserIdForRead();
    const [all, conn] = await Promise.all([getAllPortfolios(userId), connectedTo(userId)]);
    const views = await Promise.all(all.map((p) => getLedger(p.id)));
    const symbols = [...new Set(views.flatMap((v) => Object.keys(v.holdings.positions).filter((s) => v.holdings.positions[s] !== 0)))];
    const prices = symbols.length ? (await getLedgerPrices(symbols)).prices : {};
    return all.map((p, i) => {
        const v = views[i];
        const { value, rows } = holdingsOf(v, prices);
        return {
            ...p,
            records: v.entries.length + (v.pendingEntries?.length ?? 0) + v.history.length,
            accountValueCents: value.totals.accountValueCents,
            cashCents: value.cashCents,
            totalReturnCents: value.totals.totalReturnCents,
            statementCashCents: v.statement?.cashCents ?? null,
            statementAsOf: v.statement?.asOf,
            reconciled: v.reconcile ? v.reconcile.ok : null,
            holdings: rows,
            reinvestedCents: v.entries.reduce((s, e) => s + (e.kind === 'fill' && e.reinvestment && e.qty > 0 && e.amountCents < 0 ? -e.amountCents : 0), 0),
            reinvestmentCount: v.entries.filter(e => e.kind === 'fill' && e.reinvestment && e.qty > 0 && e.amountCents < 0).length,
            dividendsNetCents: value.totals.distributionsNetCents,
            connected: conn === p.id,
        };
    });
}

type PortfolioInput = { name?: unknown; source?: unknown; role?: unknown; reinvestmentMode?: unknown; rolloverMode?: unknown; cashReserveCents?: unknown };

function readInput(input: PortfolioInput): { name: string; source: PortfolioSource; role: PortfolioRole; reinvestmentMode?: ReinvestmentMode; rolloverMode?: RolloverMode; cashReserveCents?: number } | PortfolioError {
    const name = cleanName(input?.name);
    if (!name) return 'name';
    if (!isPortfolioSource(input?.source) || !isPortfolioRole(input?.role)) return 'invalid';
    if (input.reinvestmentMode !== undefined && !isReinvestmentMode(input.reinvestmentMode)) return 'invalid';
    if (input.reinvestmentMode === 'dca' && input.role !== 'etf') return 'invalid';
    if (input.rolloverMode !== undefined && !isRolloverMode(input.rolloverMode)) return 'invalid';
    if (input.cashReserveCents !== undefined && !validReserve(input.cashReserveCents)) return 'invalid';
    if (input.role !== 'etf' && (input.rolloverMode ?? 'off') !== 'off') return 'invalid';
    if (input.role === 'record' && input.cashReserveCents) return 'invalid';
    return {
        name, source: input.source, role: input.role,
        ...(input.reinvestmentMode === undefined ? {} : { reinvestmentMode: input.reinvestmentMode }),
        ...(input.rolloverMode === undefined ? {} : { rolloverMode: input.rolloverMode }),
        ...(input.cashReserveCents === undefined ? {} : { cashReserveCents: input.cashReserveCents }),
        ...(input.role !== 'etf' ? { rolloverMode: 'off' as const } : {}),
        ...(input.role === 'record' || (input.role === 'etf' && input.rolloverMode === 'off') ? { cashReserveCents: 0 } : {}),
    };
}

async function limited(userId: string) {
    return isRateLimited(`portfolio:${userId}`, 20, 60);
}

export async function createPortfolio(input: PortfolioInput): Promise<Result<{ id: string }>> {
    const userId = await requireUserId();
    if (await limited(userId)) return { ok: false, error: 'rateLimited' };
    const v = readInput(input);
    if (typeof v === 'string') return { ok: false, error: v };
    const all = await getAllPortfolios(userId);
    if (roleTaken(all, v.role)) {
        await recordAudit(userId, 'portfolio', 'create', 'role-taken');
        return { ok: false, error: 'roleTaken' };
    }
    const id = newId();
    const db = await connectToDatabase();
    try {
        await portfolioModel(db).init();
        await portfolioModel(db).create({ userId, id, ...v, currency: 'USD', order: Math.max(0, ...all.map((p) => p.order)) + 1, archivedAt: null });
    } catch (error) {
        if ((error as { code?: number }).code === 11000) return { ok: false, error: 'roleTaken' };
        throw error;
    }
    await recordAudit(userId, 'portfolio', 'create', 'ok');
    revalidate();
    return { ok: true, id };
}

export async function updatePortfolio(id: string, input: PortfolioInput): Promise<Result> {
    const userId = await requireUserId();
    if (await limited(userId)) return { ok: false, error: 'rateLimited' };
    const v = readInput(input);
    if (typeof v === 'string') return { ok: false, error: v };
    const all = await getAllPortfolios(userId);
    const p = all.find((x) => x.id === String(id));
    if (!p) return { ok: false, error: 'notFound' };
    if (p.role !== v.role && v.cashReserveCents === undefined) v.cashReserveCents = 0;
    if (!p.archivedAt && roleTaken(all, v.role, p.id)) {
        await recordAudit(userId, 'portfolio', 'update', 'role-taken');
        return { ok: false, error: 'roleTaken' };
    }
    if (sourceLocked((await recordCount(userId, p.id)) > 0, p.source, v.source)) {
        await recordAudit(userId, 'portfolio', 'update', 'source-locked');
        return { ok: false, error: 'sourceLocked' };
    }
    // An IBKR Flex connection pulls into an IBKR Flex Portfolio only
    if (p.source === 'ibkr_flex' && v.source !== 'ibkr_flex' && (await connectedTo(userId)) === p.id) return { ok: false, error: 'hasConnection' };
    const db = await connectToDatabase();
    try {
        await portfolioModel(db).init();
        await portfolioModel(db).updateOne({ userId, id: p.id }, { $set: { ...v, ...(v.role !== 'etf' && (v.reinvestmentMode ?? p.reinvestmentMode) === 'dca' ? { reinvestmentMode: 'cash' } : {}) } });
    } catch (error) {
        if ((error as { code?: number }).code === 11000) return { ok: false, error: 'roleTaken' };
        throw error;
    }
    await recordAudit(userId, 'portfolio', 'update', 'ok');
    revalidate();
    return { ok: true };
}

/** Archive (hide; records stay, totals leave it out) or bring back. */
export async function archivePortfolio(id: string, archived: boolean): Promise<Result> {
    const userId = await requireUserId();
    if (await limited(userId)) return { ok: false, error: 'rateLimited' };
    const all = await getAllPortfolios(userId);
    const p = all.find((x) => x.id === String(id));
    if (!p) return { ok: false, error: 'notFound' };
    // Bringing one back must not make a second ETF or stock Portfolio
    if (archived && (await connectedTo(userId)) === p.id) return { ok: false, error: 'hasConnection' };
    if (!archived && roleTaken(all, p.role, p.id)) return { ok: false, error: 'roleTaken' };
    const db = await connectToDatabase();
    try {
        await portfolioModel(db).init();
        await portfolioModel(db).updateOne({ userId, id: p.id }, { $set: { archivedAt: archived ? new Date() : null } });
    } catch (error) {
        if ((error as { code?: number }).code === 11000) return { ok: false, error: 'roleTaken' };
        throw error;
    }
    await recordAudit(userId, 'portfolio', archived ? 'archive' : 'unarchive', 'ok');
    revalidate();
    return { ok: true };
}

const csvCell = (v: unknown) => {
    const s = v === undefined || v === null ? '' : String(v);
    // A leading = + - @ would run as a formula in a spreadsheet
    // (a plain number such as -12.5 stays a number; "-2+3+cmd|..." does not count as one)
    const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Every record of the Portfolio as CSV: what Delete takes away, saved first. */
export async function exportPortfolioCsv(id: string): Promise<Result<{ fileName: string; csv: string }>> {
    const userId = await requireUserIdForRead();
    const p = (await getAllPortfolios(userId)).find((x) => x.id === String(id));
    if (!p) return { ok: false, error: 'notFound' };
    const db = await connectToDatabase();
    const visible = await visibleEntries(userId);
    const [fills, flows, statements] = await Promise.all([
        fillModel(db).find({ userId, ...visible, account: p.id }).sort({ effectiveDate: 1 }).lean(),
        cashFlowModel(db).find({ userId, ...visible, account: p.id }).sort({ effectiveDate: 1 }).lean(),
        ledgerStatementModel(db).find({ userId, account: p.id }).sort({ asOf: 1 }).lean(),
    ]);
    const head = ['kind', 'postedDate', 'effectiveDate', 'symbol', 'qty', 'price', 'feesCents', 'amountCents', 'type', 'action', 'description', 'source', 'sourceRef', 'note', 'reinvestment', 'executionTime'];
    const lines = [head.join(',')];
    for (const f of fills) lines.push(['fill', f.postedDate, f.effectiveDate, f.symbol, f.qty, f.price, f.feesCents, f.amountCents, '', f.action, f.description, f.source, f.sourceRef, f.note, f.reinvestment === true ? 'true' : '', f.executionTime].map(csvCell).join(','));
    for (const c of flows) lines.push(['cash_flow', c.postedDate, c.effectiveDate, c.symbol, '', '', '', c.amountCents, c.type, c.action, c.description, c.source, c.sourceRef, c.note, '', ''].map(csvCell).join(','));
    for (const s of statements) {
        if (s.cashCents != null) lines.push(['statement_cash', s.asOf, s.asOf, '', '', '', '', s.cashCents, '', '', '', s.source ?? 'manual', '', '', '', ''].map(csvCell).join(','));
        if (s.settledCashCents != null) lines.push(['statement_settled', s.asOf, s.asOf, '', '', '', '', s.settledCashCents, '', '', '', s.source ?? 'manual', '', '', '', ''].map(csvCell).join(','));
        for (const pos of s.positions) lines.push(['statement_position', s.asOf, s.asOf, pos.symbol, pos.qty, pos.markPrice ?? '', '', '', '', '', '', s.source ?? 'manual', '', '', '', ''].map(csvCell).join(','));
    }
    const safeName = p.name.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 40) || p.id;
    return { ok: true, fileName: `portfolio-${safeName}.csv`, csv: lines.join('\r\n') + '\r\n' };
}

/**
 * Delete a Portfolio. Without records: at once. With records: `confirmName` must be its name, and the records go
 * with it (the client downloads exportPortfolioCsv first). An IBKR Flex connection that pulls into it must be removed
 * first (that takes the password, in Profile → broker).
 */
export async function deletePortfolio(id: string, confirmName?: string): Promise<Result<{ removed: number }>> {
    const userId = await requireUserId();
    if (await limited(userId)) return { ok: false, error: 'rateLimited' };
    const p = (await getAllPortfolios(userId)).find((x) => x.id === String(id));
    if (!p) return { ok: false, error: 'notFound' };
    if ((await connectedTo(userId)) === p.id) {
        await recordAudit(userId, 'portfolio', 'delete', 'has-connection');
        return { ok: false, error: 'hasConnection' };
    }
    const records = await recordCount(userId, p.id);
    if (records > 0 && String(confirmName ?? '').trim() !== p.name) {
        await recordAudit(userId, 'portfolio', 'delete', 'confirm');
        return { ok: false, error: 'confirm' };
    }
    const db = await connectToDatabase();
    const filter = { userId, account: p.id };
    // The migrated ETF Portfolio also owns the imports saved before R10, which carry no account
    await markPortfoliosMigrated(userId);
    const [f, c, s] = await ledgerWrite(db, userId, p.id, () => Promise.all([
        fillModel(db).deleteMany(filter),
        cashFlowModel(db).deleteMany(filter),
        ledgerStatementModel(db).deleteMany(filter),
        ledgerImportModel(db).deleteMany({ userId, ...legacyImportFilter(p.id) }),
    ]));
    await portfolioModel(db).deleteOne({ userId, id: p.id });
    await recordAudit(userId, 'portfolio', 'delete', 'ok');
    revalidate();
    return { ok: true, removed: f.deletedCount + c.deletedCount + s.deletedCount };
}
