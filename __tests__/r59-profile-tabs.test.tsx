// @vitest-environment happy-dom
import { act } from 'react';
import { readFileSync } from 'node:fs';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => nav, useSearchParams: () => new URLSearchParams('tab=plan') }));
const spies = vi.hoisted(() => ({
    getPolicyState: vi.fn(async () => ({})), getFundingState: vi.fn(async () => ({})), getWithholdingRate: vi.fn(async () => 0.3),
    getLedgers: vi.fn(), getLedgerSummary: vi.fn(async () => ({})), getIbkrStatus: vi.fn(async () => ({})), getSecretAudit: vi.fn(async () => []),
    getApiKeyStatus: vi.fn(async () => ({})), getMarketDataStatus: vi.fn(async () => ({})),
    getFocusMode: vi.fn(async () => false), getFocusHidesMarket: vi.fn(async () => false), getSecContactEmail: vi.fn(async () => ''),
    listUserAccounts: vi.fn(async () => [{ providerId: 'credential' }]),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/lib/better-auth/auth', () => ({ auth: { api: { listUserAccounts: spies.listUserAccounts } } }));
vi.mock('@/lib/actions/funding.actions', () => ({ getFundingState: spies.getFundingState }));
vi.mock('@/lib/actions/chart.actions', () => ({ getWithholdingRate: spies.getWithholdingRate }));
vi.mock('@/lib/actions/events.actions', () => ({ getSecContactEmail: spies.getSecContactEmail }));
vi.mock('@/lib/actions/policy.actions', () => ({ getPolicyState: spies.getPolicyState }));
vi.mock('@/lib/actions/behavior.actions', () => ({ getFocusMode: spies.getFocusMode, getFocusHidesMarket: spies.getFocusHidesMarket }));
vi.mock('@/lib/actions/api-keys.actions', () => ({ getApiKeyStatus: spies.getApiKeyStatus }));
vi.mock('@/lib/market/data-status', () => ({ getMarketDataStatus: spies.getMarketDataStatus }));
vi.mock('@/lib/portfolio', () => ({ portfolioByRole: async (userId: string, role: string) => ({ id: role, name: userId + role, other: 'internal' }) }));
vi.mock('@/lib/secrets/schwab', () => ({ getSchwabStatus: async () => ({ state: 'empty' }) }));
vi.mock('@/lib/ibkr/sync', () => ({ ibkrPortfolioId: async () => 'flex2' }));
vi.mock('@/lib/actions/ledger.actions', () => ({ getLedgers: spies.getLedgers, getLedgerSummary: spies.getLedgerSummary }));
vi.mock('@/lib/actions/ibkr.actions', () => ({ getIbkrStatus: spies.getIbkrStatus, getSecretAudit: spies.getSecretAudit }));

import { entryTarget, PROFILE_ANCHOR_TAB, parseProfileTab, profileHref } from '@/lib/profile-tabs';
import { loadProfileTab } from '@/lib/profile-tab-data';
import { ProfileHashRedirect, ProfileTabBar, ProfileTabPanel, ProfileTabsProvider } from '@/components/profile/ProfileTabs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={zh}>{ui}</NextIntlClientProvider>));
const tabs = () => [...host.querySelectorAll<HTMLAnchorElement>('[role="tab"]')];

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    nav.push.mockReset();
    nav.push.mockImplementation(() => new Promise(() => {}));
    for (const s of Object.values(spies)) s.mockClear();
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    window.location.hash = '';
});

describe('R59 tab and URL (B221)', () => {
    it('?tab= picks the tab, anything else falls back to plan', () => {
        expect(parseProfileTab('data')).toBe('data');
        expect(parseProfileTab('nope')).toBe('plan');
        expect(parseProfileTab(undefined)).toBe('plan');
        expect(parseProfileTab(['data'])).toBe('plan');
    });
    it('a click changes ?tab= and selects the tab at once', async () => {
        await render(<ProfileTabsProvider tab="plan"><ProfileTabBar /><ProfileTabPanel><p>x</p></ProfileTabPanel></ProfileTabsProvider>);
        const data = tabs().find((a) => a.textContent?.includes('数据源'))!;
        await act(async () => { data.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); });
        expect(nav.push).toHaveBeenCalledWith('/profile?tab=data', { scroll: false });
        expect(data.getAttribute('aria-selected')).toBe('true');
        expect(host.querySelector('[role="tabpanel"]')!.getAttribute('aria-busy')).toBe('true');
    });
    it('links elsewhere point at the right tab', () => {
        expect(profileHref('time-zone')).toBe('/profile?tab=prefs#time-zone');
        expect(profileHref('policy')).toBe('/profile?tab=plan#policy');
        expect(profileHref('daily-bars', { bars: 'problems' })).toBe('/profile?tab=data&bars=problems#daily-bars');
        for (const [file, href] of [
            ['components/calculator/Calculator.tsx', '/profile?tab=plan#policy'],
            ['components/FocusNotice.tsx', '/profile?tab=prefs#focus-mode'],
            ['components/chart/DecisionChart.tsx', '/profile?tab=plan#withholding'],
            ['lib/overview/status.ts', '/profile?tab=broker#broker-connection'],
        ]) expect(readFileSync(file, 'utf8'), file).toContain(href);
    });
});

describe('R59 old anchors (B222)', () => {
    it.each(['api-keys', 'focus-mode', 'time-zone', 'policy', 'withholding', 'broker-connection', 'data-sources'])('/profile#%s opens its tab', async (id) => {
        window.location.hash = `#${id}`;
        await render(<ProfileTabsProvider tab="plan"><ProfileHashRedirect hasTabParam={false} tab="plan" /><ProfileTabBar /></ProfileTabsProvider>);
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); // R67: the redirect waits one tick for the router
        const want = PROFILE_ANCHOR_TAB[id];
        if (want === 'plan') expect(nav.push).not.toHaveBeenCalled();
        else expect(nav.push).toHaveBeenCalledWith(`/profile?tab=${want}#${id}`, { scroll: false });
    });
    it.each(['statement-schwab', 'data-in-acct_2', 'manual-entry'])('scrolls the workspace after #%s mounts', async id => {
        const targetTab = id.startsWith('data-in-') ? 'broker' : 'entry';
        expect(profileHref(id)).toBe('/profile?tab=' + targetTab + '#' + id);
        window.location.hash = '#' + id;
        await render(<ProfileTabsProvider tab={targetTab}><main className="workspace"><ProfileHashRedirect hasTabParam tab={targetTab} /></main></ProfileTabsProvider>);
        const workspace = host.querySelector('main')!;
        const scroll = vi.spyOn(workspace, 'scrollTo').mockImplementation(() => {});
        await new Promise(r => setTimeout(r, 12));
        expect(scroll).not.toHaveBeenCalled();
        const target = document.createElement('section');
        target.id = id;
        vi.spyOn(target, 'getClientRects').mockReturnValue([new DOMRect()] as unknown as DOMRectList);
        vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 1087, 300, 400));
        workspace.appendChild(target);
        await vi.waitFor(() => expect(scroll).toHaveBeenCalledWith({ top: 1075 }));
        expect(nav.push).not.toHaveBeenCalled();
    });
    it.each([['statement-acct_2', '&portfolio=acct_2'], ['manual-entry', '']])('migrates old broker links to #%s', async (id, scope) => {
        window.location.hash = '#' + id;
        await render(<ProfileTabsProvider tab="broker"><ProfileHashRedirect hasTabParam tab="broker" /></ProfileTabsProvider>);
        await vi.waitFor(() => expect(nav.push).toHaveBeenCalledWith('/profile?tab=entry' + scope + '#' + id, { scroll: false }));
    });
    it('an explicit ?tab= is not overridden by the hash', async () => {
        window.location.hash = '#api-keys';
        await render(<ProfileTabsProvider tab="plan"><ProfileHashRedirect hasTabParam tab="plan" /></ProfileTabsProvider>);
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        expect(nav.push).not.toHaveBeenCalled();
    });
});

describe('R67 a hash followed while Profile is open', () => {
    it('switches to the tab that holds the block', async () => {
        window.location.hash = '';
        await render(<ProfileTabsProvider tab="plan"><ProfileHashRedirect hasTabParam tab="plan" /></ProfileTabsProvider>);
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        nav.push.mockClear();
        await act(async () => {
            window.location.hash = '#data-sources';
            window.dispatchEvent(new HashChangeEvent('hashchange'));
            await new Promise((r) => setTimeout(r, 0));
        });
        expect(nav.push).toHaveBeenCalledWith('/profile?tab=data#data-sources', { scroll: false });
    });
});

describe('R59 nothing lost (B223)', () => {
    it('keeps the original settings in panels and provider controls', () => {
        const src = readFileSync('components/profile/ProfileSections.tsx', 'utf8');
        const titles = new Set([...src.matchAll(/<Panel[^>]*title=\{t\('([A-Za-z]+)'\)/g)].map((m) => m[1]));
        expect([...titles].sort()).toEqual(['dataSourcesTitle', 'focusTitle', 'passwordTitle', 'policyTitle', 'secEmailTitle', 'signInMethodsTitle', 'stockPlansTitle', 'timeZoneTitle', 'title']);
        for (const block of ['<ApiKeysCard', '<FundingDayCard', '<BrokerConnectionCard', '<DataEntryPanels']) expect(src).toContain(block);
    });
});

describe('R59 reads only the open tab (B224)', () => {
    it('plan does not read API keys or market data', async () => {
        const plan = await loadProfileTab('plan', 'u1');
        if (plan.tab !== 'plan') throw Error('expected plan');
        expect(plan.accounts).toEqual({ etf: { id: 'etf', name: 'u1etf' }, stock: { id: 'stock', name: 'u1stock' } });
        expect(spies.getPolicyState).toHaveBeenCalled();
        expect(spies.getApiKeyStatus).not.toHaveBeenCalled();
        expect(spies.getMarketDataStatus).not.toHaveBeenCalled();
        expect(spies.getLedgerSummary).not.toHaveBeenCalled();
    });
    it('never silently redirects a named ledger to the default portfolio', () => {
        const rows = [{ id: 'retirement', role: 'record' }, { id: 'plan', role: 'etf' }];
        expect(entryTarget(rows)).toBe(rows[1]);
        expect(entryTarget(rows, 'plan', 'statement-retirement')).toBe(rows[0]);
        expect(entryTarget(rows, 'archived')).toBeUndefined();
        expect(entryTarget(rows, 'plan', 'statement-unknown')).toBeUndefined();
    });
    it('reads only the fields required to book and reconcile, without requesting credentials', async () => {
        spies.getLedgers.mockResolvedValueOnce([{ account: 'alpha', portfolio: { name: 'Alpha', source: 'manual', role: 'etf' },
            holdings: { positions: { ZZZ: 1, ABC: 3 } }, fills: [{ note: 'private' }], reconcile: null }]);
        const result = await loadProfileTab('entry', 'u1', { portfolio: 'alpha' });
        expect(result).toEqual({ tab: 'entry', open: 'alpha', portfolios: [
            { id: 'alpha', name: 'Alpha', role: 'etf', source: 'manual', symbols: ['ABC', 'ZZZ'], reconcile: null },
        ] });
        expect(spies.getIbkrStatus).not.toHaveBeenCalled();
        expect(spies.getSecretAudit).not.toHaveBeenCalled();
        expect(spies.getApiKeyStatus).not.toHaveBeenCalled();
    });
    it('maps the Flex destination even when it is not the first portfolio', async () => {
        spies.getLedgers.mockResolvedValueOnce(['flex1', 'flex2'].map(account => ({ account, portfolio: { source: 'ibkr_flex' } })));
        const data = await loadProfileTab('broker', 'u1');
        if (data.tab !== 'broker') throw Error('expected broker');
        expect(data.schwab).toEqual({ state: 'empty' });
        expect(data.entry.map(row => row.syncTarget)).toEqual([false, true]);
    });
    it('data reads API keys and market data only', async () => {
        await loadProfileTab('data', 'u1');
        expect(spies.getMarketDataStatus).toHaveBeenCalledWith('u1', { filter: undefined });
        expect(spies.getPolicyState).not.toHaveBeenCalled();
        expect(spies.listUserAccounts).not.toHaveBeenCalled();
    });
});

describe('R59 accessibility (B225)', () => {
    it('tablist with aria-selected, arrow keys move and select', async () => {
        await render(<ProfileTabsProvider tab="plan"><ProfileTabBar /></ProfileTabsProvider>);
        expect(host.querySelector('[role="tablist"]')).not.toBeNull();
        expect(tabs().map((a) => a.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false', 'false', 'false', 'false']);
        expect(tabs().every((a) => a.querySelector('svg'))).toBe(true); // lucide icons, no emoji
        await act(async () => { tabs()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
        expect(document.activeElement).toBe(tabs()[1]);
        expect(nav.push).toHaveBeenCalledWith('/profile?tab=portfolio', { scroll: false });
        await act(async () => { tabs()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
        expect(nav.push).toHaveBeenLastCalledWith('/profile?tab=security', { scroll: false });
    });
    it('the licence lines sit outside the tab content, so every tab shows them', () => {
        const page = readFileSync('app/(root)/profile/page.tsx', 'utf8');
        const panelEnd = page.indexOf('</ProfileTabsProvider>');
        expect(page.indexOf('data-chart-credit')).toBeGreaterThan(panelEnd);
        expect(page.indexOf('data-source-link')).toBeGreaterThan(panelEnd);
    });
});
