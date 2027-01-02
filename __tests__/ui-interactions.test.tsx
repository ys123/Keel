// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';
import SearchCommand, { openSearchForList, SearchButton } from '@/components/SearchCommand';
import IbkrSyncControls from '@/components/ibkr/IbkrSyncControls';

const spies = vi.hoisted(() => ({ add: vi.fn(async () => ({ ok: true })), push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => spies }));
vi.mock('@/lib/actions/watchlist-lists.actions', () => ({ addSymbolToList: spies.add }));
vi.mock('@/lib/actions/search.actions', () => ({ searchStocksForPalette: vi.fn() }));
vi.mock('@/lib/actions/ibkr.actions', () => ({ uploadIbkrXml: vi.fn() }));
vi.mock('@/lib/actions/ledger.actions', () => ({ setActionRule: vi.fn() }));
vi.mock('@/lib/background/client', () => ({ syncIbkrNow: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    vi.clearAllMocks();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const render = (node: React.ReactNode) => act(async () => {
    root.render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{node}</NextIntlClientProvider>);
});
const stocks = Array.from({ length: 12 }, (_, i) => ({ symbol: 'S' + i, name: 'Company ' + i, exchange: '', type: '', isInWatchlist: false }));
const key = (key: string) => act(async () => {
    document.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
});
const selected = () => document.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('data-value');

describe('stock palette', () => {
    it('registers ten popular options and returns focus on Esc', async () => {
        await render(<><SearchButton>Open</SearchButton><SearchCommand initialStocks={stocks} /></>);
        const button = host.querySelector('button')!;
        await act(async () => { button.focus(); button.click(); });
        expect(document.querySelectorAll('[role="option"]')).toHaveLength(10);
        await key('ArrowDown');
        expect(selected()).toBe('view:S1');
        await key('ArrowUp');
        expect(selected()).toBe('view:S0');
        await key('Escape');
        await vi.waitFor(() => expect(document.activeElement === button).toBe(true));
    });
    it('keeps add separate from view and only writes on an explicit add', async () => {
        await render(<SearchCommand initialStocks={stocks} />);
        await act(async () => { openSearchForList('id', 'Test'); });
        expect(selected()).toBe('view:S0');
        await key('ArrowDown');
        expect(selected()).toBe('add:S0');
        await key('Enter');
        expect(spies.add).toHaveBeenCalledWith('id', 'S0', 'Company 0');
        expect(spies.push).not.toHaveBeenCalled();
        await act(async () => { document.querySelector<HTMLElement>('[data-value="view:S0"]')!.click(); });
        expect(spies.push).toHaveBeenCalledWith('/stocks/S0');
        expect(spies.add).toHaveBeenCalledTimes(1);
    });
});

describe('IBKR booking status', () => {
    const status = { connected: true, unreadable: false, paused: [], canSave: false, lastSyncOk: true, lastSyncAt: '2026-12-22T15:00:00Z' };
    it('shows the full warning count and routes only incomplete transactions to manual entry', async () => {
        const notes = ['Transfer · not booked: no amount', 'Flex Query sections Transfers · not booked: not in the query, add it', 'FX · not booked: only USD is booked'];
        await render(<IbkrSyncControls account="flex2" status={{ ...status, lastWarningCount: 25, lastWarnings: notes }} />);
        expect(host.querySelector('summary')?.textContent).toBe('上次导入 · 25 条未入账（原因如下）');
        expect(host.querySelectorAll('a[href="/profile?tab=entry&portfolio=flex2#manual-entry"]')).toHaveLength(1);
        expect(host.querySelector('a[href="#ibkr-setup"]')).toBeTruthy();
        expect(host.querySelectorAll('li')).toHaveLength(3);
    });
    it('keeps older currency warnings separate from a failed pull', async () => {
        await render(<IbkrSyncControls status={{ ...status, lastSyncOk: false, lastWarnings: ['FX · not booked: only USD is booked'] }} />);
        expect(host.textContent).not.toContain('拉取成功');
        expect(host.querySelector('a[href*="#manual-entry"]')).toBeNull();
    });
});
