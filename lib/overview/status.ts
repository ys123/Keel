import { profileHref } from '@/lib/profile-tabs';

// R52: the Overview status bar. One line per thing that needs handling, each linking to where it is handled; none when
// all is well. Pure, so the three conditions can be tested without the page.

export type StatusKey = 'brokerNotConnected' | 'tokenExpiring' | 'tokenExpired' | 'stale' | 'events';
export type StatusLine = { key: StatusKey; href: string; days?: number; symbols?: string[]; count?: number };

export type StatusInput = {
    /** null: IBKR status could not be read (nothing is said about it) */
    ibkr: { connected: boolean; token?: { state: 'ok' | 'expiring' | 'expired'; daysLeft: number } } | null;
    /** Symbols whose stored daily bars are more than one session behind */
    staleSymbols: readonly string[];
    pendingEvents: number;
};

export function overviewStatus(input: StatusInput): StatusLine[] {
    const out: StatusLine[] = [];
    const broker = '/profile?tab=broker#broker-connection';
    if (input.ibkr && !input.ibkr.connected) out.push({ key: 'brokerNotConnected', href: broker });
    else if (input.ibkr?.token && input.ibkr.token.state !== 'ok') {
        out.push(input.ibkr.token.state === 'expired'
            ? { key: 'tokenExpired', href: broker }
            : { key: 'tokenExpiring', href: broker, days: input.ibkr.token.daysLeft });
    }
    if (input.staleSymbols.length > 0) out.push({ key: 'stale', href: profileHref('daily-bars', { bars: 'problems' }), symbols: [...input.staleSymbols] });
    if (input.pendingEvents > 0) out.push({ key: 'events', href: '/ledger#pending-events', count: input.pendingEvents });
    return out;
}
