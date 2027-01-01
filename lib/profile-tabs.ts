// R59: Profile's horizontal tabs. The selection lives in ?tab= (default 'plan'); every Panel keeps its id, and an old
// /profile#id link is sent to the tab that holds that id. Pure, shared by the page, the tab bar and links elsewhere.

import { PORTFOLIO_ID_RE } from './portfolio-rules';

export const PROFILE_TABS = ['plan', 'portfolio', 'broker', 'entry', 'data', 'prefs', 'security'] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];
export const DEFAULT_PROFILE_TAB: ProfileTab = 'plan';

/** Which tab holds each anchor on the old one-page Profile (and the anchors added since). */
export const PROFILE_ANCHOR_TAB: Record<string, ProfileTab> = {
    policy: 'plan',
    'funding-day': 'plan',
    withholding: 'plan',
    'stock-plans': 'plan',
    'market-closures': 'plan',
    portfolio: 'portfolio',
    'broker-connection': 'broker',
    'broker-csv': 'broker',
    'broker-manual': 'broker',
    'schwab-api': 'broker',
    ibkr: 'broker',
    'ibkr-setup': 'broker',
    'manual-entry': 'entry',
    'api-keys': 'data',
    'data-sources': 'data',
    'daily-bars': 'data',
    'focus-mode': 'prefs',
    'time-zone': 'prefs',
    'sec-email': 'prefs',
    'sign-in-methods': 'security',
    password: 'security',
};

export function profileTabForAnchor(id: string): ProfileTab | undefined {
    const account = /^(?:statement|data-in)-(.+)$/.exec(id)?.[1];
    if (account && PORTFOLIO_ID_RE.test(account)) return id.startsWith('statement-') ? 'entry' : 'broker';
    return Object.hasOwn(PROFILE_ANCHOR_TAB, id) ? PROFILE_ANCHOR_TAB[id] : undefined;
}

export function parseProfileTab(value: unknown): ProfileTab {
    return typeof value === 'string' && (PROFILE_TABS as readonly string[]).includes(value) ? (value as ProfileTab) : DEFAULT_PROFILE_TAB;
}

/** A link to a block of Profile: /profile?tab=<its tab>#<id>. */
export function profileHref(anchor: string, extra?: Record<string, string>): string {
    const tab = profileTabForAnchor(anchor) ?? DEFAULT_PROFILE_TAB;
    const q = new URLSearchParams({ tab, ...(extra ?? {}) });
    return `/profile?${q.toString()}#${anchor}`;
}

/** IBKR sync lives in the broker connection, not in the manual/CSV entry panels. */
export function brokerImportHref(account?: string, source?: string): string {
    if (source === 'ibkr_flex') return '/profile?tab=broker#ibkr';
    if (source === 'manual' && account && PORTFOLIO_ID_RE.test(account)) return entryHref(account);
    return account ? `/profile?tab=broker#data-in-${encodeURIComponent(account)}` : '/profile?tab=broker';
}

export function entryHref(portfolio: string, statement = false) {
    return profileHref(statement ? `statement-${portfolio}` : 'manual-entry', { portfolio });
}

/** Resolve only against the caller's active portfolios. A statement link always names its own account. */
export function entryTarget<T extends { id: string; role: string }>(rows: T[], selected?: string, hash = '') {
    const id = hash.startsWith('statement-') ? hash.slice('statement-'.length) : selected;
    if (id) return rows.find(p => p.id === id);
    return rows.find(p => p.role === 'etf') ?? rows[0];
}
