// R59: Profile's horizontal tabs. The selection lives in ?tab= (default 'plan'); every Panel keeps its id, and an old
// /profile#id link is sent to the tab that holds that id. Pure, shared by the page, the tab bar and links elsewhere.

import { PORTFOLIO_ID_RE } from './portfolio-rules';

// R60 added portfolio (README §14: six tabs)
export const PROFILE_TABS = ['plan', 'portfolio', 'broker', 'data', 'prefs', 'security'] as const;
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
    ibkr: 'broker',
    'ibkr-setup': 'broker',
    'manual-entry': 'broker',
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
    if (account && PORTFOLIO_ID_RE.test(account)) return 'broker';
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
    return account ? `/profile?tab=broker#data-in-${encodeURIComponent(account)}` : '/profile?tab=broker';
}
