// R60: Portfolio rules that need no database, shared by the server, Profile and the tests.

import type { RolloverMode } from '@/lib/ledger/rollover';
import type { ReinvestmentMode } from '@/lib/ledger/reinvestment';

export const PORTFOLIO_SOURCES = ['ibkr_flex', 'schwab_csv', 'manual'] as const;
export type PortfolioSource = (typeof PORTFOLIO_SOURCES)[number];
/** etf: the ETF plan's account (ETF order card, cycle review, fill quality); stock: the stock side (stock order cards,
 *  the 15% single-stock limit, reason-card reviews); record: kept in the ledger and in the totals only. */
export const PORTFOLIO_ROLES = ['etf', 'stock', 'record'] as const;
export type PortfolioRole = (typeof PORTFOLIO_ROLES)[number];
/** At most one Portfolio per user has each of these roles. */
export const UNIQUE_ROLES: readonly PortfolioRole[] = ['etf', 'stock'];

export type Portfolio = {
    id: string;
    name: string;
    source: PortfolioSource;
    role: PortfolioRole;
    currency: 'USD';
    reinvestmentMode?: ReinvestmentMode;
    rolloverMode?: RolloverMode;
    cashReserveCents?: number;
    order: number;
    archivedAt: string | null;
};

export const NAME_MAX = 40;
export const PORTFOLIO_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
export const isPortfolioSource = (v: unknown): v is PortfolioSource => (PORTFOLIO_SOURCES as readonly string[]).includes(String(v));
export const isPortfolioRole = (v: unknown): v is PortfolioRole => (PORTFOLIO_ROLES as readonly string[]).includes(String(v));

export function cleanName(raw: unknown): string | null {
    const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
    return s.length >= 1 && [...s].length <= NAME_MAX ? s : null;
}

// ---- migration (README §14 R60): the only place that names the two brokers' accounts ---------------------------
// The two accounts every ledger had before R60. Their ids stay 'schwab' and 'ibkr', so no ledger row, statement,
// fill-quality row or review snapshot changes. Roles follow what the code did before R60: the ETF order card, cycle
// review and fill quality read Schwab; the stock order cards and the 15% limit read IBKR.
export const MIGRATED_ETF_ID = 'schwab';
export const MIGRATED_STOCK_ID = 'ibkr';
export const DEFAULT_PORTFOLIOS: readonly Omit<Portfolio, 'archivedAt'>[] = [
    { id: MIGRATED_ETF_ID, name: '嘉信', source: 'schwab_csv', role: 'etf', currency: 'USD', order: 1 },
    { id: MIGRATED_STOCK_ID, name: 'IBKR', source: 'ibkr_flex', role: 'stock', currency: 'USD', order: 0 },
];
/** Imports saved before R10 carry no account: they were all Schwab CSV files, now the migrated ETF Portfolio's. */
export const legacyImportFilter = (account: string): { account: string | { $in: (string | null)[] } } => (account === MIGRATED_ETF_ID ? { account: { $in: [MIGRATED_ETF_ID, null] } } : { account });
/** An IBKR Flex connection saved before R60 belongs to the migrated IBKR Portfolio. */
export const connectionPortfolioId = (c: { portfolioId?: string | null } | null | undefined) => c?.portfolioId || MIGRATED_STOCK_ID;

// ---- constraints --------------------------------------------------------------------------------------------------

export type PortfolioError = 'invalid' | 'name' | 'roleTaken' | 'sourceLocked' | 'notFound' | 'hasConnection' | 'confirm' | 'rateLimited';

/** A second ETF or stock Portfolio is refused (archived ones don't count). */
export function roleTaken(list: readonly Portfolio[], role: PortfolioRole, exceptId?: string): boolean {
    return UNIQUE_ROLES.includes(role) && list.some((p) => p.role === role && p.id !== exceptId && !p.archivedAt);
}

/** The source is how the records came in: once there are records, it can't change. */
export const sourceLocked = (hasRecords: boolean, from: PortfolioSource, to: PortfolioSource) => hasRecords && from !== to;

/** Matches no Portfolio: a query for a role nobody has finds nothing. Generated ids are 12 letters and digits. */
export const NONE_ID = '__none__';

export const byOrder = (a: Portfolio, b: Portfolio) => a.order - b.order || a.name.localeCompare(b.name);
