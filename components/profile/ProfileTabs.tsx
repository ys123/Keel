'use client';

import { createContext, useContext, useEffect, useOptimistic, useRef, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { useSwitchNavigation } from '@/hooks/useSwitchNavigation';
import { BookOpenText, Briefcase, CalendarClock, Database, KeyRound, Landmark, Loader2, SlidersHorizontal, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { PORTFOLIO_ID_RE } from '@/lib/portfolio-rules';
import { cn } from '@/lib/utils';
import { profileTabForAnchor, PROFILE_TABS, type ProfileTab } from '@/lib/profile-tabs';

// R59: the tab bar under the name card. Selection in ?tab=; a click selects the tab at once (useOptimistic) and shows
// its skeleton until the server has rendered the new tab; arrow keys move between tabs (WAI-ARIA tabs pattern, automatic
// activation). Narrow screens scroll the bar sideways instead of wrapping.
const ICONS: Record<ProfileTab, LucideIcon> = {
    plan: CalendarClock, portfolio: Briefcase, broker: Landmark, entry: BookOpenText, data: Database, prefs: SlidersHorizontal, security: KeyRound,
};

type Switch = { account?: string; choose: (id: string, hash?: string) => void; href: (next: ProfileTab, hash?: string) => string; tab: ProfileTab; rendered: ProfileTab; pending: boolean; select: (tab: ProfileTab, hash?: string) => void };
const Ctx = createContext<Switch | null>(null);

export function ProfileTabsProvider({ tab, children }: { tab: ProfileTab; children: ReactNode }) {
    const params = useSearchParams();
    const { pending, go } = useSwitchNavigation();
    const [optimistic, setOptimistic] = useOptimistic(tab);
    const requested = params?.get('portfolio') ?? '';
    const account = PORTFOLIO_ID_RE.test(requested) ? requested : undefined;
    // Local selectors already have all their rows. Reflect them in the current history entry without a new fetch.
    const choose = (id: string, hash?: string) => {
        const url = new URL(window.location.href);
        url.searchParams.set('tab', tab);
        if (id) url.searchParams.set('portfolio', id);
        else url.searchParams.delete('portfolio');
        url.hash = hash ?? '';
        window.history.replaceState(null, '', url);
    };
    const href = (next: ProfileTab, hash?: string) => {
        const q = new URLSearchParams({ tab: next });
        const target = hash?.startsWith('statement-') ? hash.slice(10) : account;
        if (target && PORTFOLIO_ID_RE.test(target)) q.set('portfolio', target);
        return `/profile?${q.toString()}${hash ? `#${hash}` : ''}`;
    };
    const select = (next: ProfileTab, hash?: string) => {
        if (next === optimistic && !hash) return;
        go(href(next, hash), () => setOptimistic(next));
    };
    return <Ctx.Provider value={{ account, choose, href, tab: optimistic, rendered: tab, pending, select }}>{children}</Ctx.Provider>;
}

export const useProfileSwitch = (): Switch => useContext(Ctx) ?? { choose: () => {}, href: next => `/profile?tab=${next}`, tab: 'plan', rendered: 'plan', pending: false, select: () => {} };

export function ProfileTabBar({ tabs = PROFILE_TABS }: { tabs?: readonly ProfileTab[] }) {
    const t = useTranslations('ProfileTabs');
    const { tab, pending, select, href } = useProfileSwitch();
    const refs = useRef<(HTMLAnchorElement | null)[]>([]);
    useEffect(() => {
        const show = () => {
            const el = refs.current[tabs.indexOf(tab)];
            const bar = el?.parentElement;
            if (!el || !bar) return;
            const r = el.getBoundingClientRect(), b = bar.getBoundingClientRect();
            if (r.left < b.left) bar.scrollLeft += r.left - b.left;
            else if (r.right > b.right) bar.scrollLeft += r.right - b.right;
        };
        show();
        window.addEventListener('resize', show);
        return () => window.removeEventListener('resize', show);
    }, [tab, tabs]);
    const onKey = (e: React.KeyboardEvent, i: number) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'Home' ? -i : e.key === 'End' ? tabs.length - 1 - i : 0;
        if (!step) return;
        e.preventDefault();
        const j = (i + step + tabs.length) % tabs.length;
        refs.current[j]?.focus();
        select(tabs[j]);
    };
    return (
        <div role="tablist" aria-label={t('label')} className="profile-nav" data-testid="profile-tabs" id="profile-tabs">
            {tabs.map((id, i) => {
                const Icon = ICONS[id];
                const selected = tab === id;
                return (
                    <a
                        key={id}
                        ref={(el) => { refs.current[i] = el; }}
                        role="tab"
                        id={`profile-tab-${id}`}
                        aria-selected={selected}
                        aria-controls="profile-tabpanel"
                        tabIndex={selected ? 0 : -1}
                        href={href(id)}
                        onClick={(e) => {
                            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                            e.preventDefault();
                            select(id);
                        }}
                        onKeyDown={(e) => onKey(e, i)}
                        className={cn('pill h-9 flex-none gap-1.5 whitespace-nowrap px-3.5', selected && 'is-up')}
                    >
                        <Icon className="size-4" aria-hidden />
                        {t(id)}
                        {selected && pending && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
                    </a>
                );
            })}
        </div>
    );
}

// While another tab loads, its skeleton shows at once in place of the old tab (2026-12-13: the old tab used to stay,
// dimmed and unclickable, which read as "the tab doesn't respond"). Nothing is ever locked against clicks.
export function ProfileTabPanel({ children }: { children: ReactNode }) {
    const { tab, rendered, pending } = useProfileSwitch();
    const loading = pending && tab !== rendered;
    return (
        <div
            role="tabpanel"
            id="profile-tabpanel"
            aria-labelledby={`profile-tab-${tab}`}
            aria-busy={loading || undefined}
            className="flex w-full min-w-0 flex-col gap-3"
        >
            {loading ? <ProfileTabSkeleton /> : children}
        </div>
    );
}

export const ProfileTabSkeleton = () => (
    <section className="hatch" aria-busy="true" data-testid="profile-tab-skeleton">
        <div className="card flex flex-col gap-3 p-5">
            {[0, 1, 2].map((i) => <span key={i} className="h-4 animate-pulse rounded-md bg-hover" style={{ width: `${80 - i * 15}%` }} />)}
        </div>
    </section>
);

// An old link (/profile#api-keys, before the tabs) opens the tab that holds that block, then scrolls to it. `tab` is the
// tab the server rendered, so the scroll happens once that tab's blocks exist. R67: also when only the hash changes
// (a /profile#x link followed while Profile is already open does not load the page again).
export function ProfileHashRedirect({ hasTabParam, tab }: { hasTabParam: boolean; tab: ProfileTab }) {
    const { select } = useProfileSwitch();
    const selectRef = useRef(select);
    selectRef.current = select;
    useEffect(() => {
        let stop = () => {};
        const go = (explicitTab: boolean) => {
            stop();
            let id: string;
            try { id = decodeURIComponent(window.location.hash.slice(1)); } catch { return; }
            const target = profileTabForAnchor(id);
            if (!target) return;
            if (target !== tab) {
                if (!explicitTab || (target === 'entry' && tab === 'broker')) selectRef.current(target, id);
                return;
            }
            // Suspense can stream the broker forms after the tab shell. Wait for the
            // visible section, then scroll only the app workspace, below the tab bar.
            const root = document.querySelector('main.workspace') ?? document.body;
            let frame = 0;
            const locate = () => {
                const section = document.getElementById(id);
                if (!section || !root.contains(section)) return;
                // Reveal any collapsed parents of old links, including the Flex guide.
                for (let node: HTMLElement | null = section; node && node !== root; node = node.parentElement) {
                    if (node instanceof HTMLDetailsElement) node.open = true;
                }
                if (!section.getClientRects().length) return;
                stop();
                if (root === document.body) section.scrollIntoView({ block: 'start' });
                else root.scrollTo({ top: root.scrollTop + section.getBoundingClientRect().top - root.getBoundingClientRect().top - (document.getElementById('profile-tabs')?.offsetHeight ?? 0) - 12 });
            };
            const schedule = () => {
                window.cancelAnimationFrame(frame);
                frame = window.requestAnimationFrame(locate);
            };
            const observer = new MutationObserver(schedule);
            const limit = window.setTimeout(() => stop(), 15000);
            stop = () => {
                window.clearTimeout(limit);
                window.cancelAnimationFrame(frame);
                observer.disconnect();
            };
            observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'style'] });
            schedule();
        };
        let hash = window.location.hash;
        const first = window.setTimeout(() => go(hasTabParam), 0);
        const onHash = () => {
            if (window.location.hash === hash) return;
            hash = window.location.hash;
            window.clearTimeout(first);
            go(false);
        };
        window.addEventListener('hashchange', onHash);
        return () => { stop(); window.clearTimeout(first); window.removeEventListener('hashchange', onHash); };
    }, [tab, hasTabParam]);
    return null;
}
