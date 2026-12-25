// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';

vi.mock('next/dynamic', () => ({ default: () => () => <div data-chart-canvas /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/market', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/background/client', () => ({ getWatchData: vi.fn(async () => null), saveWatchLayout: vi.fn(async () => ({ ok: true })), getIntraday: vi.fn(async () => null), getWatchDrawings: vi.fn(async () => []), saveWatchDrawing: vi.fn(async () => ({ ok: true })), deleteWatchDrawing: vi.fn(async () => ({ ok: true })), clearWatchDrawings: vi.fn(async () => ({ ok: true, removed: 0 })), saveWatchTemplate: vi.fn(async () => ({ ok: true, templates: [] })), deleteWatchTemplate: vi.fn(async () => []), getGridPage: vi.fn(async () => null) }));
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());

import WatchWorkspace from '@/components/chart/WatchWorkspace';
import WatchSessionBeacon, { watchClock } from '@/components/chart/WatchSessionBeacon';
import DecisionChart from '@/components/chart/DecisionChart';
import { DEFAULT_LAYOUT, MAX_LAYOUT_BYTES, parseWatchLayout, type WatchLayout } from '@/lib/chart/watch-layout';
import { buildSeries, type SeriesBar } from '@/lib/chart/series';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import { parseWatchSession, watchWeeks } from '@/lib/watch';
import { shortcutFor } from '@/lib/chart/shortcuts';
import type { ChartData, WatchData } from '@/lib/chart/store';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { readWatchLayout, writeWatchLayout } from '@/lib/chart/watch-layout-store';

// R68 (B255–B260): the watch page's shell

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const days: string[] = [];
for (let d = '2022-01-03'; days.length < 800; d = addDays(d, 1)) if (isTradingDay(d)) days.push(d);
const bars: SeriesBar[] = days.map((date, i) => ({ date, open: 100, high: 101, low: 99, close: 100 + 10 * Math.sin(i / 30) + i / 20, divCash: i % 63 === 62 ? 0.5 : 0, splitFactor: 1 }));
const watch = (symbol: string): WatchData => ({
    symbol, isFund: true, points: buildSeries(bars, 0.3), withholding: 0.3, keptCount: 0, dividends: [], splits: [], events: [], earnings: [],
    source: 'tiingo', lastDate: days.at(-1)!, fetchedAt: '2026-12-09T00:00:00Z', stale: false,
});

let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{ui}</NextIntlClientProvider>));
const click = (el: Element | null) => act(() => { (el as HTMLElement).click(); });
const key = (k: string, target: EventTarget = window) => act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
const modeShown = () => document.querySelector('[data-chart="watch"]')!.getAttribute('data-watch-mode');

beforeEach(() => {
    // happy-dom's sendBeacon really posts; the page's beacons go nowhere here
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: () => true });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.useRealTimers();
});

describe('B255 the mode popover', () => {
    it('the icon opens four choices; picking grid changes the icon and closes it; Esc and outside close it; key 3 picks grid', async () => {
        const save = vi.fn(async () => ({ ok: true }));
        await render(<WatchWorkspace context="market" data={watch('QQQI')} peers={[watch('QQQ')]} layout={DEFAULT_LAYOUT} save={save} />);
        expect(modeShown()).toBe('compare');
        await click(document.querySelector('[data-mode-button]'));
        expect(document.querySelectorAll('[data-mode-menu] [data-mode]')).toHaveLength(4);
        await click(document.querySelector('[data-mode="grid"]'));
        expect(modeShown()).toBe('grid');
        expect(document.querySelector('[data-mode-button]')!.getAttribute('data-mode-button')).toBe('grid');
        expect(document.querySelector('[data-mode-menu]')).toBeNull();

        await click(document.querySelector('[data-mode-button]'));
        expect(document.querySelector('[data-mode-menu]')).not.toBeNull();
        await key('Escape', document.activeElement ?? document.body);
        expect(document.querySelector('[data-mode-menu]')).toBeNull();

        await key('1');
        expect(modeShown()).toBe('single');
        await key('3');
        expect(modeShown()).toBe('grid');
    });

    it('keys do nothing while typing in a field', () => {
        const input = document.createElement('input');
        expect(shortcutFor({ key: '3', target: input, ctrlKey: false, metaKey: false, altKey: false })).toBeNull();
        expect(shortcutFor({ key: '3', target: document.body, ctrlKey: false, metaKey: false, altKey: false })).toBe('mode:grid');
        expect(shortcutFor({ key: '3', target: document.body, ctrlKey: true, metaKey: false, altKey: false })).toBeNull();
    });

    it('a stock page offers grid only for a fund', async () => {
        await render(<WatchWorkspace context="stock" data={{ ...watch('AAPL'), isFund: false }} layout={DEFAULT_LAYOUT} save={async () => ({})} />);
        expect(modeShown()).toBe('single');
        await click(document.querySelector('[data-mode-button]'));
        expect([...document.querySelectorAll('[data-mode-menu] [data-mode]')].map((e) => e.getAttribute('data-mode'))).toEqual(['single', 'compare', 'gallery']);
    });
});

describe('B256 remembers the mode', () => {
    beforeAll(async () => { await startMemoryDb(); });
    afterAll(async () => { await stopMemoryDb(); });

    it('the change is saved 500 ms after the last one; a new user starts on compare', async () => {
        vi.useFakeTimers();
        const save = vi.fn(async (l: WatchLayout) => { await writeWatchLayout('u1', l); return { ok: true }; });
        await clearMemoryDb();
        expect((await readWatchLayout('u1')).mode).toBe('compare');
        await render(<WatchWorkspace context="market" data={watch('QQQI')} layout={await readWatchLayout('u1')} save={save} />);
        await key('3');
        await key('4');
        await key('3');
        expect(save).not.toHaveBeenCalled();
        await act(async () => { vi.advanceTimersByTime(500); });
        expect(save).toHaveBeenCalledTimes(1);
        vi.useRealTimers();
        await (save.mock.results[0].value as Promise<unknown>);
        // "refresh": the page reads the stored layout again
        expect((await readWatchLayout('u1')).mode).toBe('grid');
        expect((await readWatchLayout('someone-new')).mode).toBe('compare');
    });

    it('the server keeps only a checked layout under 8 KB', () => {
        expect(parseWatchLayout({ mode: 'grid', range: '5y', junk: 1, compare: ['qqq', 'bad symbol!', 'QQQ'] })).toMatchObject({ mode: 'grid', range: '5y', compare: ['QQQ'] });
        expect(parseWatchLayout({ mode: 'nope' })!.mode).toBe('compare');
        expect(parseWatchLayout({ layers: Array.from({ length: 200 }, (_, i) => ({ uid: `x${i}`, kind: 'sma', params: { n: 'x'.repeat(40) } })) })).toBeNull();
        expect(JSON.stringify({ a: 'x'.repeat(MAX_LAYOUT_BYTES) }).length).toBeGreaterThan(MAX_LAYOUT_BYTES);
        expect(parseWatchLayout('mode=grid')).toBeNull();
    });
});

describe('B257 full screen', () => {
    it('without the Fullscreen API the panel becomes a fixed overlay; Esc leaves it', async () => {
        const proto = HTMLElement.prototype as { requestFullscreen?: unknown };
        const saved = proto.requestFullscreen;
        proto.requestFullscreen = undefined;
        await render(<WatchWorkspace context="market" data={watch('QQQI')} layout={{ ...DEFAULT_LAYOUT, mode: 'single' }} save={async () => ({})} />);
        await click(document.querySelector('[data-fullscreen-button]'));
        const panel = document.querySelector('[data-chart="watch"]')!;
        expect(panel.getAttribute('data-fullscreen')).toBe('true');
        expect(panel.className).toContain('fixed');
        await click(document.querySelector('[data-layers-button]'));
        expect(document.querySelector('[role="dialog"]')).toBeTruthy();
        await key('Escape', document.activeElement ?? document.body);
        expect(document.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
        expect(panel.getAttribute('data-fullscreen')).toBe('true');
        await key('Escape');
        expect(panel.getAttribute('data-fullscreen')).toBeNull();
        proto.requestFullscreen = saved;
    });

    it('with the API, the panel itself is asked to go full screen', async () => {
        const proto = HTMLElement.prototype as { requestFullscreen?: unknown };
        const saved = proto.requestFullscreen;
        const asked: Element[] = [];
        proto.requestFullscreen = function (this: Element) { asked.push(this); return Promise.resolve(); };
        await render(<WatchWorkspace context="market" data={watch('QQQI')} layout={DEFAULT_LAYOUT} save={async () => ({})} />);
        await click(document.querySelector('[data-fullscreen-button]'));
        expect(asked).toEqual([document.querySelector('[data-chart="watch"]')]);
        proto.requestFullscreen = saved;
    });
});

describe('review: popovers in real full screen', () => {
    it('the mode menu opens inside the full-screen panel, not under document.body (which the browser hides)', async () => {
        const proto = HTMLElement.prototype as { requestFullscreen?: unknown };
        const saved = proto.requestFullscreen;
        let fsEl: Element | null = null;
        Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fsEl });
        proto.requestFullscreen = function (this: Element) { fsEl = document.querySelector('[data-chart="watch"]'); document.dispatchEvent(new Event('fullscreenchange')); return Promise.resolve(); };
        await render(<WatchWorkspace context="market" data={watch('QQQI')} layout={{ ...DEFAULT_LAYOUT, mode: 'single' }} save={async () => ({})} />);
        const panel = document.querySelector('[data-chart="watch"]')!;
        await click(document.querySelector('[data-fullscreen-button]'));
        expect(panel.getAttribute('data-fullscreen')).toBe('true');
        expect(panel.className).not.toContain('fixed');
        await click(document.querySelector('[data-mode-button]'));
        const menu = document.querySelector('[data-mode-menu]');
        expect(menu).not.toBeNull();
        expect(panel.contains(menu)).toBe(true);
        proto.requestFullscreen = saved;
        Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
    });
});

describe('B258 time per mode', () => {
    it('30 s single, then 20 s grid, then leave: two beacons, single then grid', async () => {
        vi.useFakeTimers({ now: Date.parse('2026-12-14T15:00:00Z') });
        const sent: string[] = [];
        Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: (_u: string, b: Blob) => { void b.text().then((t) => sent.push(t)); return true; } });
        await render(<WatchSessionBeacon path="/market" mode="single" />);
        vi.advanceTimersByTime(30_000);
        await render(<WatchSessionBeacon path="/market" mode="grid" />);
        vi.advanceTimersByTime(20_000);
        await act(() => root.render(null));
        await vi.runAllTimersAsync();
        await Promise.resolve();
        vi.useRealTimers();
        await new Promise((r) => setTimeout(r, 0));
        const rows = sent.map((s) => JSON.parse(s));
        expect(rows.map((r) => [r.mode, r.seconds])).toEqual([['single', 30], ['grid', 20]]);
    });

    it('the clock carries mode and full screen; the server accepts old bodies as compare', () => {
        let now = 0;
        const c = watchClock('/market', () => now, 'gallery', true);
        now = 12_000;
        expect(JSON.parse(c.stop()!)).toMatchObject({ mode: 'gallery', fullscreen: true, seconds: 12 });
        const t = Date.now();
        expect(parseWatchSession({ path: '/market', startedAt: t - 5000, seconds: 5 }, t)).toMatchObject({ mode: 'compare', fullscreen: false });
        expect(parseWatchSession({ path: '/market', startedAt: t - 5000, seconds: 5, mode: 'grid', fullscreen: true }, t)).toMatchObject({ mode: 'grid', fullscreen: true });
        expect(parseWatchSession({ path: '/market', startedAt: t - 5000, seconds: 5, mode: 'heatmap' }, t)).toBeNull();
    });
});

describe('B259 review page: minutes per mode', () => {
    it('sums each mode per week; old rows count as compare', () => {
        const now = Date.parse('2026-12-16T12:00:00Z');
        const [week] = watchWeeks({
            sessions: [
                { at: Date.parse('2026-12-14T15:00:00Z'), seconds: 600, mode: 'single' },
                { at: Date.parse('2026-12-14T16:00:00Z'), seconds: 300, mode: 'grid' },
                { at: Date.parse('2026-12-15T16:00:00Z'), seconds: 120 },
                { at: Date.parse('2026-12-15T17:00:00Z'), seconds: 180, mode: 'gallery' },
            ],
            offPlanFills: [], policyChanges: [], now, weeks: 1,
        });
        expect(week.minutes).toBe(20);
        expect(week.byMode).toEqual({ single: 10, compare: 2, grid: 5, gallery: 3, overview: 0 });
    });

    it('the review page has the by-mode column', () => {
        const src = readFileSync('app/(root)/performance/page.tsx', 'utf8');
        expect(src).toContain("t('watchByMode')");
        expect(src).toContain('data-by-mode');
        expect(zh.Performance.watchByMode).toBe('按模式（分钟）');
    });
});

describe('B260 the decision chart is unchanged', () => {
    it('no mode icon, layers, full screen or drawing toolbar on the decision view', async () => {
        const w = watch('QQQI');
        const data: ChartData = { ...w, fills: [], avgCost: null, heldQty: 0, distributionsNetCents: 0, band: null, withholdingCheck: null };
        await render(<DecisionChart data={data} stockLimit={null} rates={null} />);
        const html = host.innerHTML;
        for (const mark of ['data-mode-button', 'data-fullscreen-button', 'data-layers-button', 'data-draw-toolbar', 'data-watch-toolbar']) expect(html).not.toContain(mark);
        const src = readFileSync('components/chart/DecisionChart.tsx', 'utf8');
        expect(src).not.toMatch(/WatchWorkspace|useFullscreen|ModeMenu|indicators|drawing/);
    });
});
