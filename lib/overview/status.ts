import { brokerImportHref, profileHref } from '@/lib/profile-tabs';

// R52: the Overview status bar. One line per thing that needs handling, each linking to where it is handled; none when
// all is well. Pure, so the conditions can be tested without the page.
// Order is the new-user priority: an unresolved order first, then ledger differences waiting on the user, then the
// first import into an empty ETF ledger, then broker connection, then market data. IBKR is only mentioned when a
// Portfolio actually depends on it — a Schwab-CSV account can run the whole cycle without a Flex token. A symbol
// with no daily bars at all is "no data yet", not "stale": there is no date to be behind from.

export type StatusKey = 'pendingOrder' | 'events' | 'firstImport' | 'brokerNotConnected' | 'tokenExpiring' | 'tokenExpired' | 'noBars' | 'stale';
export type StatusLine = { key: StatusKey; href: string; days?: number; symbols?: string[]; count?: number; source?: string };

export type StatusInput = {
    /** null: IBKR status could not be read (nothing is said about it) */
    ibkr: { connected: boolean; token?: { state: 'ok' | 'expiring' | 'expired'; daysLeft: number } } | null;
    /** Whether any Portfolio in use reads from IBKR Flex; without one, "not connected" is not a task */
    ibkrNeeded?: boolean;
    /** An order was marked placed and its fill is not in the ledger yet */
    pendingOrder?: boolean;
    /** The ETF ledger is still empty: the first import, by that Portfolio's source */
    firstImport?: { account: string; source: string } | null;
    /** Symbols with no stored daily bars at all */
    noBarSymbols?: readonly string[];
    /** Symbols whose stored daily bars are more than one session behind */
    staleSymbols: readonly string[];
    pendingEvents: number;
};

export function overviewStatus(input: StatusInput): StatusLine[] {
    const out: StatusLine[] = [];
    const broker = '/profile?tab=broker#broker-connection';
    if (input.pendingOrder) out.push({ key: 'pendingOrder', href: '/plan' });
    if (input.pendingEvents > 0) out.push({ key: 'events', href: '/ledger#pending-events', count: input.pendingEvents });
    if (input.firstImport) {
        out.push({
            key: 'firstImport',
            href: brokerImportHref(input.firstImport.account, input.firstImport.source),
            source: input.firstImport.source,
        });
    }
    if (input.ibkr && !input.ibkr.connected) {
        if (input.ibkrNeeded) out.push({ key: 'brokerNotConnected', href: broker });
    } else if (input.ibkrNeeded && input.ibkr?.token && input.ibkr.token.state !== 'ok') {
        out.push(input.ibkr.token.state === 'expired'
            ? { key: 'tokenExpired', href: broker }
            : { key: 'tokenExpiring', href: broker, days: input.ibkr.token.daysLeft });
    }
    if (input.noBarSymbols?.length) out.push({ key: 'noBars', href: profileHref('daily-bars', { bars: 'problems' }), symbols: [...input.noBarSymbols] });
    if (input.staleSymbols.length > 0) out.push({ key: 'stale', href: profileHref('daily-bars', { bars: 'problems' }), symbols: [...input.staleSymbols] });
    return out;
}
