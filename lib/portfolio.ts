import 'server-only';
// R60: the user's Portfolios. The first read for a user with none creates the two migrated ones (idempotent: the
// unique (userId, id) index makes a second, concurrent creation a no-op). Everything that used to pick the 'schwab' or
// 'ibkr' account by name asks here by role instead: portfolioByRole(userId, 'etf' | 'stock').

import { cache } from 'react';
import { connectToDatabase } from '@/database/mongoose';
import { portfolioModel, type IPortfolio } from '@/database/models/portfolio.model';
import { byOrder, DEFAULT_PORTFOLIOS, NONE_ID, type Portfolio, type PortfolioRole } from '@/lib/portfolio-rules';

const toPortfolio = (r: Pick<IPortfolio, 'id' | 'name' | 'source' | 'role' | 'currency' | 'order' | 'archivedAt'>): Portfolio => ({
    id: r.id, name: r.name, source: r.source, role: r.role, currency: 'USD', order: r.order ?? 0,
    archivedAt: r.archivedAt ? new Date(r.archivedAt).toISOString() : null,
});

/** Creates the two migrated Portfolios for a user who has none. Runs once per user; safe to run again. */
export async function ensurePortfolios(userId: string): Promise<void> {
    const db = await connectToDatabase();
    const Model = portfolioModel(db);
    if (await Model.exists({ userId })) return;
    try {
        await Model.insertMany(DEFAULT_PORTFOLIOS.map((p) => ({ ...p, userId, archivedAt: null })), { ordered: false });
    } catch (e) {
        // Another request created them first (duplicate key): nothing to do
        if (!(e && typeof e === 'object' && 'code' in e && (e as { code: number }).code === 11000) && !String((e as Error)?.message).includes('E11000')) throw e;
    }
}

async function readPortfolios(userId: string): Promise<Portfolio[]> {
    await ensurePortfolios(userId);
    const db = await connectToDatabase();
    const rows = await portfolioModel(db).find({ userId }, { _id: 0, id: 1, name: 1, source: 1, role: 1, currency: 1, order: 1, archivedAt: 1 }).lean();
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
    return (await getPortfolios(userId)).find((p) => p.role === role) ?? null;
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
