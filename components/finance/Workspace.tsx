'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

const tabs = {
    ledger: ['assets', 'positions', 'records', 'flow', 'reconcile'],
    performance: ['summary', 'cycles', 'annual', 'rules', 'history'],
} as const;
type Page = keyof typeof tabs;
type Tab = typeof tabs[Page][number];

function selected(page: Page, value?: string | null, hash = ''): Tab {
    // Older links (overview notifications, Profile, search) have only an anchor.
    if (page === 'ledger') {
        if (/^#(pending-events|reconcile-|portfolio-)/.test(hash)) return 'reconcile';
        if (/^#(records|entry-)/.test(hash)) return 'records';
        if (hash.startsWith('#holding-')) return 'positions';
    } else {
        if (/^#(behavior|stocks|shadow|rules)/.test(hash)) return 'history';
        if (/^#(cycle-|fill-|receipts)/.test(hash)) return 'cycles';
        if (hash === '#annual-review-panel') return 'annual';
        if (/^#(protocol|review-protocol)/.test(hash)) return 'rules';
    }
    return tabs[page].find(key => key === value) ?? tabs[page][0];
}

const TabContext = createContext<{ tab: Tab; open: (key: Tab) => void } | null>(null);

export function TabContent({ name, children }: { name: Tab; children: ReactNode }) {
    const current = useContext(TabContext);
    return <div data-finance-pane={name} hidden={!!current && current.tab !== name} className="finance-stack">{children}</div>;
}

export function TabLink({ name, children }: { name: Tab; children: ReactNode }) {
    const current = useContext(TabContext);
    return <button type="button" className="finance-link" onClick={() => current?.open(name)}>{children}<ChevronRight /></button>;
}

type Props = {
    page: Page;
    initial?: string;
    children: ReactNode;
    action?: ReactNode;
    selection?: ReactNode;
    accounts?: { id: string; name: string }[];
    account?: string;
};

export default function Workspace({ page, initial, selection, accounts, account, action, children }: Props) {
    const t = useTranslations('Finance');
    const [tab, setTab] = useState<Tab>(() => selected(page, initial));
    const nav = useRef<HTMLElement>(null);
    const keys: readonly Tab[] = tabs[page];

    useEffect(() => {
        let frame = 0;
        const sync = () => {
            const url = new URL(window.location.href);
            setTab(selected(page, url.searchParams.get('tab'), url.hash));
            cancelAnimationFrame(frame);
            if (url.hash) frame = requestAnimationFrame(() => {
                const node = document.getElementById(url.hash.slice(1));
                if (!node) return;
                for (let el = node.parentElement; el; el = el.parentElement) {
                    if (el instanceof HTMLDetailsElement) el.open = true;
                }
                node.scrollIntoView({ block: 'start' });
            });
        };
        const anchor = (event: MouseEvent) => {
            if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            const href = event.target instanceof Element ? event.target.closest('a')?.getAttribute('href') : null;
            if (!href?.startsWith('#') || !document.getElementById(href.slice(1))) return;
            event.preventDefault();
            const url = new URL(window.location.href);
            url.hash = href;
            url.searchParams.set('tab', selected(page, url.searchParams.get('tab'), href));
            if (url.href !== window.location.href) window.history.pushState(null, '', url.href);
            sync();
        };
        const root = nav.current?.parentElement;
        sync();
        root?.addEventListener('click', anchor, true);
        window.addEventListener('popstate', sync);
        window.addEventListener('hashchange', sync);
        return () => {
            root?.removeEventListener('click', anchor, true);
            window.removeEventListener('popstate', sync);
            window.removeEventListener('hashchange', sync);
            cancelAnimationFrame(frame);
        };
    }, [page, initial, account]);

    useEffect(() => {
        const bar = nav.current;
        const active = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
        if (!bar || !active) return;
        if (active.offsetLeft < bar.scrollLeft || active.offsetLeft + active.offsetWidth > bar.scrollLeft + bar.clientWidth)
            bar.scrollLeft = Math.max(0, active.offsetLeft - 12);
    }, [tab]);

    function open(key: Tab) {
        const url = new URL(window.location.href);
        url.hash = '';
        if (key !== 'records') url.searchParams.delete('entry');
        url.searchParams.set('tab', key);
        if (url.href !== window.location.href) window.history.pushState(null, '', url.href);
        setTab(key);
        // AppShell has its own scroll container, not the document scrolling element.
        nav.current?.parentElement?.scrollIntoView({ block: 'start' });
    }

    return <TabContext.Provider value={{ tab, open }}>
        <div className="finance-page">
            <header className="finance-header"><h1>{t(page)}</h1><div className="finance-inline">{action}</div></header>
            <nav className="finance-tabs" role="tablist" aria-label={t(page)} ref={nav}>
                {keys.map((key, i) => <button key={key} type="button" role="tab" id={`${page}-tab-${key}`}
                    tabIndex={tab === key ? 0 : -1} aria-selected={tab === key} aria-controls={`${page}-content`}
                    onClick={() => open(key)} onKeyDown={e => {
                        const to = e.key === 'ArrowLeft' ? (i + keys.length - 1) % keys.length : e.key === 'ArrowRight' ? (i + 1) % keys.length
                            : e.key === 'Home' ? 0 : e.key === 'End' ? keys.length - 1 : -1;
                        if (to < 0) return;
                        e.preventDefault();
                        open(keys[to]);
                        nav.current?.querySelectorAll('button')[to]?.focus({ preventScroll: true });
                    }}>{t(key)}</button>)}
            </nav>
            {selection}
            {accounts && accounts.length > 1 && <nav className="finance-scopes" aria-label={t('portfolio')}>
                {[{ id: '', name: t('all') }, ...accounts].map(a =>
                    <Link key={a.id} prefetch={false} aria-current={a.id === (account || '') ? 'page' : undefined}
                        href={{ pathname: '/performance', query: { tab, ...(a.id && { account: a.id }) } }}>{a.name}</Link>)}
            </nav>}
            <div id={`${page}-content`} className="finance-stack" role="tabpanel" aria-labelledby={`${page}-tab-${tab}`}>{children}</div>
        </div>
    </TabContext.Provider>;
}

export function FinanceLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
    return <Link prefetch={false} href={href} className={cn('finance-link', className)}>{children}<ArrowUpRight /></Link>;
}
