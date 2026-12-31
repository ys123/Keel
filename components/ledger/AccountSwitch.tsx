'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { FinanceLink, TabLink } from '@/components/finance/Workspace';
import { brokerImportHref, entryHref } from '@/lib/profile-tabs';
import { cn } from '@/lib/utils';

// /ledger Portfolio cards (R60, fixed 2026-12-13): every Portfolio's section is already on the page (the "All" view
// shows them all), so a card only shows or hides sections on the client and writes ?account= with history.pushState
// (Next keeps useSearchParams in step; no server render). A click therefore answers at once and can't be lost to a
// navigation that never commits. Back/forward follow ?account= too.
type Switch = { selected: string | null; select: (id: string | null) => void };
const Ctx = createContext<Switch | null>(null);

const urlFor = (id: string | null) => {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('account', id);
    else url.searchParams.delete('account');
    url.searchParams.delete('entry');
    url.hash = '';
    return `${url.pathname}${url.search}`;
};

export function AccountSwitchProvider({ initial, ids, children }: { initial: string | null; ids: string[]; children: ReactNode }) {
    const [selected, setSelected] = useState<string | null>(initial);
    useEffect(() => {
        const onPop = () => {
            const id = new URL(window.location.href).searchParams.get('account');
            setSelected(id && ids.includes(id) ? id : null);
        };
        onPop();
        window.addEventListener('popstate', onPop);
        return () => window.removeEventListener('popstate', onPop);
    }, [ids]);
    const select = (id: string | null) => {
        if (id === selected) return;
        setSelected(id);
        window.history.pushState(null, '', urlFor(id));
    };
    return <Ctx.Provider value={{ selected, select }}>{children}</Ctx.Provider>;
}

export const useSwitch = (): Switch => useContext(Ctx) ?? { selected: null, select: () => {} };

/** One card on top: "all" (id null) or a Portfolio. A real link (opens in a new tab with ⌘/Ctrl), handled in place on a plain click. */
export function AccountCard({ id, href, children }: { id: string | null; href: string; children: ReactNode }) {
    const { selected, select } = useSwitch();
    const on = selected === id;
    return (
        <a
            href={href}
            aria-current={on ? 'page' : undefined}
            data-account-card={id ?? 'all'}
            onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                select(id);
            }}
            // inset ring: the row scrolls sideways (overflow-x-auto), which clipped an outer ring
            className={cn('card @container flex min-w-[260px] flex-1 flex-col gap-3 p-3.5 text-[13px] tabular-nums transition-colors hover:bg-hover', on && 'bg-brand-soft/40 ring-1 ring-inset ring-brand')}
        >
            {children}
        </a>
    );
}

/** A Portfolio's section: shown under "All" and under its own card. */
export function AccountSection({ id, children }: { id: string; children: ReactNode }) {
    const { selected } = useSwitch();
    return (
        <div className={cn('finance-stack', selected !== null && selected !== id && 'hidden')} data-portfolio={id} hidden={selected !== null && selected !== id}>
            {children}
        </div>
    );
}


/** One view of the dashboard: shown only while its card is the selected one (null: "All"). `also` shows it under
 *  "All" too (a single Portfolio, where the formula row is not drawn). */
export function AccountView({ id, also = false, children }: { id: string | null; also?: boolean; children: ReactNode }) {
    const { selected } = useSwitch();
    const on = selected === id || (also && selected === null);
    return (
        <div className={cn(!on && 'hidden')} hidden={!on} data-account-view={id ?? 'all'}>
            {children}
        </div>
    );
}

type PortfolioScope = { id: string; name: string; source: string; check: boolean };

export function PortfolioBar({ rows }: { rows: PortfolioScope[] }) {
    const t = useTranslations('Finance');
    const { selected, select } = useSwitch();
    const count = rows.filter(r => (!selected || selected === r.id) && r.check).length;
    if (!rows.length) return null;
    return <div className="finance-line">
        <nav className="finance-scopes" aria-label={t('portfolio')}>
            {rows.length > 1 && <button aria-current={!selected ? 'page' : undefined} onClick={() => select(null)}>{t('all')}</button>}
            {rows.map(r => <button type="button" key={r.id} aria-current={selected === r.id || rows.length === 1 ? 'page' : undefined}
                onClick={() => select(r.id)}>{r.name}</button>)}
        </nav>
        {!!count && <span className="finance-inline text-warn"><TabLink name="reconcile">{t('pendingAccounts', { count })}</TabLink></span>}
    </div>;
}

export function LedgerActions({ rows }: { rows: Pick<PortfolioScope, 'id' | 'source'>[] }) {
    const t = useTranslations('Finance');
    const { selected } = useSwitch();
    const row = rows.find(r => r.id === selected) ?? (rows.length === 1 ? rows[0] : undefined);
    return <>
        <FinanceLink href={'/performance' + (selected ? '?account=' + encodeURIComponent(selected) : '')}>{t('seeReview')}</FinanceLink>
        {row?.source !== 'manual' && <FinanceLink href={brokerImportHref(row?.id, row?.source)}>{t('brokerSync')}</FinanceLink>}
        <FinanceLink href={row ? entryHref(row.id) : '/profile?tab=entry#manual-entry'} className="btn">{t('manualEntry')}</FinanceLink>
    </>;
}
