// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock('next/navigation', () => ({ useRouter: () => nav }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/actions/watchlist-lists.actions', () => ({ createWatchlistList: vi.fn(), deleteWatchlistList: vi.fn(), removeSymbolFromList: vi.fn(), addSymbolToList: vi.fn() }));
vi.mock('@/lib/actions/watchlist.actions', () => ({ addToWatchlist: vi.fn(), removeFromWatchlist: vi.fn() }));
vi.mock('@/lib/actions/alert.actions', () => ({ createAlert: vi.fn() }));
vi.mock('@/lib/actions/watchlist-note.actions', () => ({ saveWatchlistNote: vi.fn() }));
const db = vi.hoisted(() => ({ latest: {} as Record<string, { date: string; close: number; fetchedAt: string; count: number } | null> }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/market/daily-bars', () => ({ getStoredLatest: vi.fn(async () => db.latest) }));
const finnhub = vi.hoisted(() => ({ getWatchlistData: vi.fn() }));
vi.mock('@/lib/actions/finnhub.actions', () => finnhub);

import NamedListTabs from '@/components/watchlist/NamedListTabs';
import { ListSwitchBody, ListSwitchProvider } from '@/components/watchlist/ListSwitch';
import WatchlistTable, { enrichRows } from '@/components/watchlist/WatchlistTable';
import { getStoredWatchlistRows } from '@/lib/watchlist-rows';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A stand-in EventSource the test drives by hand
class FakeSource {
    static last: FakeSource | null = null;
    static CLOSED = 2;
    readyState = 1;
    listeners: Record<string, ((ev: MessageEvent) => void)[]> = {};
    onerror: (() => void) | null = null;
    constructor(public url: string) { FakeSource.last = this; }
    addEventListener(type: string, fn: (ev: MessageEvent) => void) { (this.listeners[type] ??= []).push(fn); }
    emit(type: string, data: unknown) { for (const fn of this.listeners[type] ?? []) fn(new MessageEvent(type, { data: JSON.stringify(data) })); }
    close() { this.readyState = 2; }
}

let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="Asia/Singapore">{ui}</NextIntlClientProvider>));
const lists = [
    { id: 'a1', name: 'Treasury Income Safety ETFs', count: 2, symbols: [] },
    { id: 'b2', name: 'EFT-Safty Bucket', count: 1, symbols: [] },
];

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    nav.push.mockReset();
    vi.stubGlobal('EventSource', FakeSource);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('R65 list switch (B212)', () => {
    it('selects the clicked tab at once and marks the table busy', async () => {
        // A push that never finishes: the transition stays pending, like a slow server render
        nav.push.mockImplementation(() => new Promise(() => {}));
        await render(
            <ListSwitchProvider activeId={null}>
                <NamedListTabs lists={lists} activeId={null} starredCount={3} />
                <ListSwitchBody><p>table</p></ListSwitchBody>
            </ListSwitchProvider>,
        );
        const tab = [...host.querySelectorAll('a')].find((a) => a.textContent?.includes('EFT-Safty'))!;
        expect(tab.getAttribute('aria-current')).toBeNull();
        await act(async () => { tab.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); });
        expect(nav.push).toHaveBeenCalledWith('/watchlist?list=b2', { scroll: false });
        expect(tab.getAttribute('aria-current')).toBe('page');
        expect(tab.className).toContain('is-up');
        expect(host.querySelector('[data-testid="list-body"]')!.getAttribute('aria-busy')).toBe('true');
    });
});

describe('R65 rows without Finnhub (B213)', () => {
    it('server rows read the database only', async () => {
        db.latest = { QQQI: { date: '2026-12-11', close: 52.1, fetchedAt: '', count: 1 }, SGOV: null };
        const rows = await getStoredWatchlistRows([{ symbol: 'QQQI', company: 'NEOS Nasdaq-100' }, { symbol: 'SGOV', company: 'iShares 0-3M' }]);
        expect(finnhub.getWatchlistData).not.toHaveBeenCalled();
        expect(rows.map((r) => [r.symbol, r.name, r.price, r.closeDate])).toEqual([['QQQI', 'NEOS Nasdaq-100', 52.1, '2026-12-11'], ['SGOV', 'iShares 0-3M', 0, undefined]]);
    });

    it('shows symbols and names at once while Finnhub takes 3 s, then fills prices', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', vi.fn(() => new Promise((done) => setTimeout(() => done({ ok: true, json: async () => [{ symbol: 'SGOV', price: 100.5, change: 0.1, changePercent: 0.1, quoteTime: 1, name: 'SGOV' }] }), 3000))));
        const rows = await getStoredWatchlistRows([{ symbol: 'SGOV', company: 'iShares 0-3M' }]);
        await render(<WatchlistTable variant="list" listId="a1" listName="T" initialRows={rows} />);
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(host.textContent).toContain('SGOV');
        expect(host.textContent).toContain('iShares 0-3M');
        expect(host.querySelector('[data-price-cell]')!.textContent).toContain('—');
        await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
        expect(host.querySelector('[data-price-cell]')!.textContent).toContain('100.5');
        expect(host.textContent).toContain('iShares 0-3M'); // a ticker-only name never replaces the stored one
    });

    it('enrichRows keeps stored values the feed does not have', () => {
        const base = [{ symbol: 'A', name: 'Alpha', price: 10, change: 0, changePercent: 0, quoteTime: 0, closeDate: '2026-12-11', currency: 'USD' }];
        expect(enrichRows(base, [{ symbol: 'A', price: 0, name: 'A' }])).toEqual(base);
        expect(enrichRows(base, [{ symbol: 'A', price: 11, change: 1, changePercent: 10, quoteTime: Date.parse("2026-12-14T15:00Z") / 1000 }])[0]).toMatchObject({ price: 11, closeDate: undefined, name: 'Alpha' });
    });
});

describe('R65 named lists take the stream (B214)', () => {
    it('updates a named list price from the Tiingo stream', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] })));
        await render(<WatchlistTable variant="list" listId="a1" listName="T" initialRows={[{ symbol: 'QQQI', name: 'NEOS', price: 52, change: 0, changePercent: 0, quoteTime: 0, closeDate: '2026-12-11', currency: 'USD' }]} />);
        expect(FakeSource.last?.url).toContain('symbols=QQQI');
        await act(async () => { FakeSource.last!.emit('quotes', { QQQI: { c: 53.25, pc: 52, t: Date.parse("2026-12-14T15:00Z") / 1000 } }); });
        expect(host.querySelector('[data-price-cell]')!.textContent).toContain('53.25');
        expect(host.querySelector('[data-price-cell]')!.textContent).not.toContain('收盘');
    });
});
