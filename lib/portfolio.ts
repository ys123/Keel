import 'server-only';
// R60: the user's Portfolios. The first read for a user with none creates the two migrated ones (idempotent: the
// unique (userId, id) index makes a second, concurrent creation a no-op). Everything that used to pick the 'schwab' or
// 'ibkr' account by name asks here by role instead: portfolioByRole(userId, 'etf' | 'stock').

import { rolloverMode } from '@/lib/ledger/rollover';
import { reinvestmentMode } from '@/lib/ledger/reinvestment';
import { cache } from 'react';
import { connectToDatabase } from '@/database/mongoose';
import { portfolioMigrationModel, portfolioModel, type IPortfolio } from '@/database/models/portfolio.model';
import { byOrder, DEFAULT_PORTFOLIOS, NONE_ID, type Portfolio, type PortfolioRole } from '@/lib/portfolio-rules';

const toPortfolio = (r: Pick<IPortfolio, 'id' | 'name' | 'source' | 'role' | 'currency' | 'reinvestmentMode' | 'rolloverMode' | 'cashReserveCents' | 'order' | 'archivedAt'>): Portfolio => ({
    id: r.id, name: r.name, source: r.source, role: r.role, currency: 'USD', reinvestmentMode: reinvestmentMode(r.reinvestmentMode), order: r.order ?? 0,
    rolloverMode: r.role === 'etf' ? rolloverMode(r.rolloverMode) : 'off',
    cashReserveCents: r.role !== 'record' ? r.cashReserveCents ?? 0 : 0,
    archivedAt: r.archivedAt ? new Date(r.archivedAt).toISOString() : null,
});

/** Notes that this user's migration is done (also when they delete Portfolios: none come back after the last one goes). */
export async function markPortfoliosMigrated(userId: string): Promise<void> {
    const db = await connectToDatabase();
    await portfolioMigrationModel(db).updateOne({ userId }, { $setOnInsert: { userId, at: new Date() } }, { upsert: true }).catch((e) => {
        if (!(e && typeof e === 'object' && 'code' in e && (e as { code: number }).code === 11000)) throw e;
    });
}

// One migration per user at a time in this process: the unique (userId, id) index refuses a second copy too, but only
// once it is built, and a fresh database builds it in the background while the first pages are already asking.
const migrating = new Map<string, Promise<void>>();

/** Creates the two migrated Portfolios for a user who has none and was never migrated. Runs once per user; safe to run again. */
export function ensurePortfolios(userId: string): Promise<void> {
    let run = migrating.get(userId);
    if (!run) {
        run = ensureOnce(userId).finally(() => migrating.delete(userId));
        migrating.set(userId, run);
    }
    return run;
}

async function ensureOnce(userId: string): Promise<void> {
    const db = await connectToDatabase();
    const Model = portfolioModel(db);
    if (await Model.exists({ userId })) return;
    // Deleted them all on purpose: stay empty (the order cards say to set one up in Profile)
    if (await portfolioMigrationModel(db).exists({ userId })) return;
    try {
        await Model.insertMany(DEFAULT_PORTFOLIOS.map((p) => ({ ...p, userId, archivedAt: null })), { ordered: false });
    } catch (e) {
        // Another request created them first (duplicate key): nothing to do
        if (!(e && typeof e === 'object' && 'code' in e && (e as { code: number }).code === 11000) && !String((e as Error)?.message).includes('E11000')) throw e;
    }
    await markPortfoliosMigrated(userId);
}

async function readPortfolios(userId: string): Promise<Portfolio[]> {
    await ensurePortfolios(userId);
    const db = await connectToDatabase();
    const rows = await portfolioModel(db).find({ userId }, { _id: 0, id: 1, name: 1, source: 1, role: 1, currency: 1, reinvestmentMode: 1, rolloverMode: 1, cashReserveCents: 1, order: 1, archivedAt: 1 }).lean();
    return rows.map(toPortfolio).sort(byOrder);
}

/** Every Portfolio of the user, archived ones last-flagged; one read per request. */
export const getAllPortfolios = cache(readPortfolios);

/** The ones in use (not archived), in display order. */
export async function getPortfolios(userId: string): Promise<Portfolio[]> {
    return (await getAllPortfolios(userId)).filter((p) => !p.archivedAt);
}

/** The one Portfolio with this role (etf / stock), or null: the order cards then say to set one up in Profile. */
export async function portfolioByRole(userId: string, role: Extract<PortfolioRole, 'etf' | 'stock'>): Promise<Portfolio | null> {
    const matches = (await getPortfolios(userId)).filter((p) => p.role === role);
    return matches.length === 1 ? matches[0] : null;
}

export async function portfolioById(userId: string, id: string, opts: { archived?: boolean } = {}): Promise<Portfolio | null> {
    const list = opts.archived ? await getAllPortfolios(userId) : await getPortfolios(userId);
    return list.find((p) => p.id === id) ?? null;
}

/** The ETF / stock Portfolio's id for a ledger query; NONE_ID (matches nothing) when there is none. */
export async function roleAccount(userId: string, role: Extract<PortfolioRole, 'etf' | 'stock'>): Promise<string> {
    return (await portfolioByRole(userId, role))?.id ?? NONE_ID;
}

/** id → name for every Portfolio (archived too, so old rows still show a name). */
export async function portfolioNames(userId: string): Promise<Record<string, string>> {
    return Object.fromEntries((await getAllPortfolios(userId)).map((p) => [p.id, p.name]));
}
