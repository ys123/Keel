// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';
import en from '@/messages/en.json';
import { DEFAULT_LAYOUT, type WatchLayout } from '@/lib/chart/watch-layout';
import { buildSeries } from '@/lib/chart/series';
import { bucketBars, marketClock, projectWatch, type Snapshot } from '@/lib/chart/live';
import type { WatchData } from '@/lib/chart/store';
import type { WatchFeed } from '@/hooks/useWatchMarket';
import WatchWorkspace from '@/components/chart/WatchWorkspace';
import IntradayChart from '@/components/chart/IntradayChart';
import WatchQuote from '@/components/chart/WatchQuote';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const events = vi.hoisted(() => ({ hover: undefined as ((v: string | null) => void) | undefined }));
vi.mock('next/dynamic', () => ({ default: () => (p: { onHover?: typeof events.hover }) => {
    events.hover = p.onHover;
    return <div data-chart-canvas />;
} }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/market', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/background/client', () => ({
    getWatchData: vi.fn(async () => null), saveWatchLayout: vi.fn(), getWatchDrawings: vi.fn(async () => []),
    getIntraday: vi.fn(async () => null), saveWatchDrawing: vi.fn(), deleteWatchDrawing: vi.fn(), clearWatchDrawings: vi.fn(),
    saveWatchTemplate: vi.fn(), deleteWatchTemplate: vi.fn(),
}));
vi.mock('@/hooks/useWatchMarket', () => ({
    useWatchMarket: () => feed,
    useWatchSeries: (base: WatchData[]) => ({ base, live: base.map(d => projectWatch(d, feed.current[d.symbol], clock)) }),
}));

const clock = marketClock(new Date('2026-12-22T14:46:26Z'));
const snapshot: Snapshot = { day: clock.day, at: clock.ms, price: 49.65, source: 'stream', ohl: { open: 49.81, high: 49.82, low: 49.58 } };
const data: WatchData = {
    symbol: 'QQQI', isFund: true, withholding: 0.3, keptCount: 0, dividends: [], splits: [], events: [], earnings: [],
    source: 'tiingo', lastDate: clock.previous, fetchedAt: '2026-12-21T23:00:00Z', stale: false,
    points: buildSeries([['2026-12-18', 48.59], [clock.previous, 50.27]].map(([date, close]) => ({
        date: String(date), open: Number(close), high: 51, low: 48, close: Number(close), divCash: 0, splitFactor: 1,
    })), 0.3),
};
const layout: WatchLayout = { ...DEFAULT_LAYOUT, mode: 'single', line: 'price', dataWindow: true };
let feed: WatchFeed;
let root: Root;
let host: HTMLDivElement;
const get = (selector: string) => host.querySelector<HTMLElement>(selector)!;
const render = (ui: React.ReactNode, locale: 'zh' | 'en' = 'zh', timeZone = 'Asia/Shanghai') => act(() => root.render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : zh} timeZone={timeZone}>{ui}</NextIntlClientProvider>));
const workspace = (view = layout) => <WatchWorkspace context="market" data={data} layout={view} save={async () => ({ ok: true })} />;
const price = () => get('[data-watch-quote]').textContent;
const hover = (time: string | null) => act(() => events.hover!(time));
beforeEach(() => {
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: () => true });
    feed = { clock, online: true, failed: false, current: { QQQI: snapshot }, extended: {}, sessions: {}, setPace: vi.fn(), pace: 1 };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
});

describe('single chart data window', () => {
    it('separates the latest quote, local timestamp and signed changes from the New York session under the cursor', async () => {
        await render(workspace());
        expect(host.querySelectorAll('[data-watch-quotes]')).toHaveLength(1);
        expect(get('[data-data-window] [data-feed-state="live"]')).toBeTruthy();
        expect(get('[data-mobile-quote]').textContent).toContain('$49.65');
        expect(get('[data-mobile-quote]').textContent).toContain('-1.23%');
        expect(get('[data-mobile-quote] time').textContent).toBe('22:46:26 GMT+8');
        expect(get('[data-mobile-quote] time').title).toContain('12月22日');
        expect(price()).toContain('$49.65');
        expect(price()).toContain('22:46:26');
        expect(price()).toContain('Tiingo 推送');
        expect(get('[data-watch-quote] .text-down').textContent).toBe('-1.23%');
        expect(get('[data-watch-quote] .text-up').textContent).toBe('+2.18%');
        expect(get('[data-dw="open"]').textContent).toBe('49.81');
        expect(get('[data-dw="close"]').previousElementSibling?.textContent).toBe('最新价（USD）');
        await hover(clock.previous);
        expect(get('[data-dw-time]').textContent).toBe(clock.previous);
        expect(get('[data-dw="close"]').textContent).toBe('50.27');
        expect(get('[data-dw="close"]').previousElementSibling?.textContent).toBe('收盘价（USD）');
        feed = { ...feed, current: { QQQI: { ...snapshot, price: 49.72 } } };
        await render(workspace());
        expect(get('[data-mobile-quote]').textContent).toContain('$49.72');
        expect(price()).toContain('$49.72');
        expect(get('[data-dw="close"]').textContent).toBe('50.27');
        await hover(null);
        expect(get('[data-dw="close"]').textContent).toBe('49.72');
    });

    it('keeps one price and one refresh control when collapsing and reopening, resetting the crosshair', async () => {
        await render(workspace(), 'en');
        await hover(clock.previous);
        const pace = 'select[aria-label="Chart refresh interval"]';
        expect(host.querySelectorAll(pace)).toHaveLength(1);
        await act(() => { get('[data-dw-collapse]').click(); });
        expect(get('[data-data-window]')).toBeNull();
        expect(get('[data-mobile-quote]')).toBeNull();
        expect(price()).toContain('$49.65');
        expect(host.querySelectorAll(pace)).toHaveLength(1);
        await act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' })); });
        expect(get('[data-data-window] [data-watch-quote]')).toBeTruthy();
        expect(host.querySelectorAll('[data-watch-quote]')).toHaveLength(1);
        expect(get('[data-dw-time]').textContent).toBe(clock.day);
        expect(get('[data-data-window]').textContent).toContain('Selected day');
    });

    it('keeps missing OHLC blank and the offline state visible instead of showing a confirmed close', async () => {
        feed = { ...feed, failed: true, current: { QQQI: { ...snapshot, ohl: undefined } } };
        await render(workspace({ ...layout, candles: true }));
        expect(get('[data-data-window] [data-feed-state="offline"]')).toBeTruthy();
        for (const key of ['open', 'high', 'low']) expect(get('[data-dw="' + key + '"]').textContent).toBe('—');
        expect(price()).toContain('开高低价不全');
        expect(get('[data-dw="close"]').textContent).toBe('49.65');
    });

    it('keeps compare mode in the toolbar even with a saved data window preference', async () => {
        await render(workspace({ ...layout, mode: 'compare' }));
        expect(get('[data-data-window]')).toBeNull();
        expect(get('[data-data-window-button]')).toBeNull();
        expect(price()).toContain('$49.65');
    });

    it('keeps intraday buckets in ET and never uses the monthly return for the one-day chart', async () => {
        const time = clock.day + 'T09:30';
        feed.sessions.QQQI = { day: clock.day, plan: 'power', bars: [{ time, open: 49.81, high: 49.82, low: 49.7, close: 49.75 }] };
        const quote = <WatchQuote series={[projectWatch(data, snapshot, clock)]} feed={feed} range="1m" intraday candles={false} panel />;
        await render(<IntradayChart symbol="QQQI" points={data.points} feed={feed} dataWindow={{ quote, onClose: vi.fn() }} />);
        expect(price()).not.toContain('区间价格');
        expect(get('[data-dw-time]').textContent).toBe(clock.day + ' 09:45 ET');
        expect(get('[data-dw="open"]').textContent).toBe('—');
        await hover(time);
        expect(get('[data-dw="open"]').textContent).toBe('49.81');
        expect(get('[data-dw="close"]').textContent).toBe('49.75');
        expect(price()).toContain('$49.65');
        await hover(null);
        expect(get('[data-dw="close"]').textContent).toBe('49.65');
    });

    it('keeps a blocked quote separate from confirmed history and omits incompatible changes', async () => {
        feed.current.QQQI = { ...snapshot, price: 12.5 };
        await render(workspace());
        expect(get('[data-feed-state="gap"]')).toBeTruthy();
        expect(price()).toContain('$12.50');
        expect(price()).not.toContain('%');
        expect(get('[data-dw-time]').textContent).toBe(clock.previous);
    });

    it('does not report synthetic OHLC when a longer interval includes an incomplete five-minute bar', () => {
        const first = { time: clock.day + 'T09:30', open: 51, high: 52, low: 49, close: 50 };
        const next = { ...first, time: clock.day + 'T09:35', close: 49.65, incomplete: true };
        for (const minutes of [15, 30, 60]) {
            expect(bucketBars([first, next], minutes)).toMatchObject([{ time: first.time, close: 49.65, incomplete: true }]);
        }
        expect(first).not.toHaveProperty('incomplete');
    });

    it('shows an empty intraday chart without dropping the latest quote or carrying over another day', async () => {
        feed.sessions.QQQI = null;
        feed.current.QQQI = undefined;
        const quote = <WatchQuote series={[data]} feed={feed} range="1m" intraday candles={false} panel />;
        await render(<IntradayChart symbol="QQQI" points={data.points} feed={feed} dataWindow={{ quote, onClose: vi.fn() }} />);
        expect(get('[data-intraday="empty"]')).toBeTruthy();
        expect(get('[data-data-window] [data-feed-state="waiting"]')).toBeTruthy();
        expect(get('[data-dw-time]')).toBeNull();
    });

    it('renders feed symbols as escaped text, with no injected elements', async () => {
        const symbol = '<b id="external">untrusted</b>';
        await render(<WatchQuote series={[{ ...data, symbol }]} feed={feed} range="1y" intraday={false} candles={false} panel />);
        expect(price()).toContain(symbol);
        expect(get('#external')).toBeNull();
    });

    it('abbreviates Eastern time but preserves the local date across midnight in another zone', async () => {
        await render(workspace(), 'zh', 'America/New_York');
        expect(price()).toContain('09:46:26 ET');
        await render(workspace(), 'zh', 'Australia/Sydney');
        expect(price()).toContain('12月23日');
        expect(price()).toContain('01:46:26');
        expect(get('[data-dw-time]').textContent).toBe(clock.day);
    });
});
