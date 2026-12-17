// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';

vi.mock('next/dynamic', () => ({ default: () => () => <div data-chart-canvas /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/market', useSearchParams: () => new URLSearchParams() }));
const saveWatchTemplate = vi.fn(async (t: unknown) => ({ ok: true as const, templates: [t] }));
vi.mock('@/lib/background/client', () => ({
    getWatchData: vi.fn(async () => null), saveWatchLayout: vi.fn(async () => ({ ok: true })), getIntraday: vi.fn(async () => null),
    getWatchDrawings: vi.fn(async () => []), saveWatchDrawing: vi.fn(async () => ({ ok: true })), deleteWatchDrawing: vi.fn(async () => ({ ok: true })), clearWatchDrawings: vi.fn(async () => ({ ok: true, removed: 0 })),
    saveWatchTemplate: (t: unknown) => saveWatchTemplate(t), deleteWatchTemplate: vi.fn(async () => []),
}));
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());

import WatchWorkspace from '@/components/chart/WatchWorkspace';
import DataWindow from '@/components/chart/DataWindow';
import MarkerMenu from '@/components/chart/MarkerMenu';
import { MAX_TEMPLATES, applyTemplate, measure, newHighLows, parseTemplate, withTemplate, type WatchTemplate } from '@/lib/chart/watch-tools';
import { formatLayerValue, watchLayers } from '@/lib/chart/layers';
import { rsiArr, smaArr } from '@/lib/chart/indicators';
import { DEFAULT_LAYOUT, parseWatchLayout, type WatchLayout } from '@/lib/chart/watch-layout';
import { buildSeries, type SeriesBar } from '@/lib/chart/series';
import { watchSpec } from '@/lib/chart/spec';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import type { WatchData } from '@/lib/chart/store';
import { readWatchTemplates, writeWatchTemplate } from '@/lib/chart/watch-layout-store';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { shortcutFor } from '@/lib/chart/shortcuts';

// R79 (B296–B299): measure, data window, templates, marker switches

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const days: string[] = [];
for (let d = '2023-01-03'; days.length < 600; d = addDays(d, 1)) if (isTradingDay(d)) days.push(d);
const bars: SeriesBar[] = days.map((date, i) => ({ date, open: 100, high: 102, low: 98, close: 100 + 15 * Math.sin(i / 40) + i / 30, divCash: i % 63 === 62 ? 0.5 : 0, splitFactor: 1 }));
const points = buildSeries(bars, 0.3);
const watch = (symbol: string): WatchData => ({
    symbol, isFund: true, points, withholding: 0.3, keptCount: 0, dividends: bars.filter((b) => b.divCash > 0).map((b) => ({ date: b.date, amount: b.divCash })), splits: [], events: [], earnings: [],
    source: 'tiingo', lastDate: days.at(-1)!, fetchedAt: '2026-12-09T00:00:00Z', stale: false,
});
const labels = { trPost: 'a', trPre: 'b', price: 'p', dividend: 'div', split: () => 's', event: () => 'e', earnings: 'er', high52: 'hi', low52: 'lo' };

let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{ui}</NextIntlClientProvider>));
const click = (el: Element | null) => act(() => { (el as HTMLElement).click(); });
const typeInto = (el: Element | null, value: string) => act(() => {
    const input = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: () => true });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    saveWatchTemplate.mockClear();
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.useRealTimers();
});

describe('B296 measure', () => {
    it('change, difference, trading days, calendar days and annualized match a hand count; nothing is stored', () => {
        const a = { time: days[10], value: 100 };
        const b = { time: days[136], value: 112 };
        const m = measure(a, b, days)!;
        const cal = (Date.parse(days[136]) - Date.parse(days[10])) / 86_400_000;
        expect(m.change).toBeCloseTo(0.12, 10);
        expect(m.diff).toBeCloseTo(12, 10);
        expect(m.sessions).toBe(126);
        expect(m.days).toBe(cal);
        expect(m.annualized).toBeCloseTo(1.12 ** (365 / cal) - 1, 10);
        // dragged right to left: the same span, the change from where the drag started
        const back = measure(b, a, days)!;
        expect(back.sessions).toBe(126);
        expect(back.change).toBeCloseTo(100 / 112 - 1, 10);
        expect(back.annualized).toBeNull();
        expect(measure(a, { time: days[12], value: 101 }, days)!.annualized).toBeNull(); // under a week
        expect(shortcutFor({ key: 'm', target: document.body, ctrlKey: false, metaKey: false, altKey: false })).toBe('measure');
    });
});

describe('B297 data window', () => {
    it("every layer's value on the crosshair day is what lib/chart/indicators.ts gives for that day", async () => {
        const settings = [{ uid: 'sma-1', kind: 'sma', params: { n: 50 } }, { uid: 'rsi-1', kind: 'rsi', params: { n: 14 } }];
        const shown = days.slice(-250);
        const outs = watchLayers(settings, { points, basis: 'price', withholding: 0.3, dividends: [], splits: [], isFund: true, shown, interval: 'day', scale: 1, priceShown: true });
        const i = days.length - 40;
        const p = points[i];
        await render(<DataWindow time={days[i]} point={{ open: p.open, high: p.high, low: p.low, close: p.price, line: p.price }} outs={outs} settings={settings} lineLabel="价格" />);
        const close = points.map((x) => x.price);
        expect(document.querySelector('[data-dw-value="sma-1:sma"]')!.textContent).toBe(formatLayerValue(smaArr(close, 50)[i], 'num'));
        expect(document.querySelector('[data-dw-value="rsi-1:rsi"]')!.textContent).toBe(formatLayerValue(rsiArr(close, 14)[i], 'num'));
        expect(document.querySelector('[data-dw="close"]')!.textContent).toBe(p.price.toFixed(2));
        expect(document.querySelector('[data-dw-layer="sma-1"]')!.textContent).toContain('均线 SMA 50');
    });

    it('off, it takes no room; the toolbar switch (and D) turns it on', async () => {
        const layout: WatchLayout = { ...DEFAULT_LAYOUT, mode: 'single' };
        await render(<WatchWorkspace context="stock" data={watch('QQQ')} layout={layout} save={async () => ({ ok: true })} />);
        expect(document.querySelector('[data-data-window]')).toBeNull();
        await click(document.querySelector('[data-data-window-button]'));
        expect(document.querySelector('[data-data-window]')).not.toBeNull();
        await act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' })); });
        expect(document.querySelector('[data-data-window]')).toBeNull();
    });
});

describe('B298 templates', () => {
    beforeAll(async () => { await startMemoryDb(); });
    afterAll(async () => { await stopMemoryDb(); });

    const tpl = (name: string): WatchTemplate => ({ name, layers: [{ uid: 'rsi-1', kind: 'rsi', params: { n: 10 } }], range: '5y', interval: 'week', line: 'price' });

    it('saved, read back, the same name replaced, the 21st refused', async () => {
        await clearMemoryDb();
        expect(parseTemplate({ ...tpl('  ETF 分配  ') })!.name).toBe('ETF 分配');
        expect(parseTemplate({ ...tpl('') })).toBeNull();
        for (let i = 0; i < MAX_TEMPLATES; i++) expect((await writeWatchTemplate('u1', tpl(`t${i}`))).ok).toBe(true);
        expect(await writeWatchTemplate('u1', tpl('t20'))).toEqual({ ok: false, reason: 'full' });
        expect((await writeWatchTemplate('u1', { ...tpl('t3'), range: '1y' })).ok).toBe(true);
        const back = await readWatchTemplates('u1');
        expect(back).toHaveLength(MAX_TEMPLATES);
        expect(back.find((t) => t.name === 't3')!.range).toBe('1y');
        expect(await readWatchTemplates('u2')).toEqual([]);
        expect(withTemplate(back, tpl('new'))).toBeNull();
    });

    it('save → another symbol → apply: layers, parameters, range, interval and line come back; drawings are not touched', async () => {
        vi.useFakeTimers();
        const save = vi.fn<(l: WatchLayout) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
        const layout: WatchLayout = { ...DEFAULT_LAYOUT, mode: 'single', range: '5y', interval: 'week', line: 'price', layers: [{ uid: 'sma-1', kind: 'sma', params: { n: 150 } }] };
        await render(<WatchWorkspace context="market" data={watch('QQQ')} layout={layout} save={save} />);
        await click(document.querySelector('[data-layers-button]'));
        await click(document.querySelector('[data-template-save-open]'));
        await typeInto(document.querySelector('[data-template-name]'), '个股估值');
        await act(async () => { (document.querySelector('[data-template-form]') as HTMLFormElement).requestSubmit(); });
        const saved = saveWatchTemplate.mock.calls[0][0] as WatchTemplate;
        expect(saved).toEqual({ name: '个股估值', layers: layout.layers, range: '5y', interval: 'week', line: 'price' });
        // a different symbol with other settings, then apply
        act(() => root.unmount());
        root = createRoot(host);
        const other: WatchLayout = { ...DEFAULT_LAYOUT, mode: 'single', range: '1y', interval: 'day', line: 'post', layers: [] };
        await render(<WatchWorkspace context="market" data={watch('SPY')} layout={other} save={save} templates={[saved]} drawings={[{ id: 'dkeep01', symbol: 'SPY', kind: 'hline', basis: 'post', points: [{ time: days[5], price: 100 }] }]} />);
        await click(document.querySelector('[data-layers-button]'));
        await click(document.querySelector('[data-template-apply-open]'));
        await click(document.querySelector('[data-template-apply="个股估值"]'));
        await act(async () => { vi.advanceTimersByTime(600); });
        const after = save.mock.calls.at(-1)![0];
        expect({ layers: after.layers, range: after.range, interval: after.interval, line: after.line }).toEqual(applyTemplate(saved));
        expect(Object.keys(applyTemplate(saved)).sort()).toEqual(['interval', 'layers', 'line', 'range']);
        // the drawing on the after-tax line is now on another line: still kept, counted in the note
        expect(document.querySelector('[data-draw-note]')!.textContent).toContain('另有 1 条线画在税后总回报下');
    });
});

describe('B299 marker switches', () => {
    it('ex-dividend off: no dividend markers; kept in the layout through a reload', async () => {
        const on = watchSpec(watch('QQQ'), { range: 'all', interval: 'day', line: 'post', candles: false, labels });
        expect(on.markers.some((m) => m.kind === 'dividend')).toBe(true);
        const off = watchSpec(watch('QQQ'), { range: 'all', interval: 'day', line: 'post', candles: false, labels, markers: { dividend: false } });
        expect(off.markers.some((m) => m.kind === 'dividend')).toBe(false);
        expect(parseWatchLayout(JSON.parse(JSON.stringify({ ...DEFAULT_LAYOUT, markers: { dividend: false } })))!.markers).toEqual({ dividend: false });

        let got: Record<string, boolean> = {};
        await render(<MarkerMenu markers={{}} onChange={(m) => { got = m; }} />);
        await click(document.querySelector('[data-markers-button]'));
        await click(document.querySelector('[data-marker-toggle="dividend"]'));
        expect(got).toEqual({ dividend: false });
    });

    it('52-week highs and lows: the closes above (below) every one of the 251 before; off until switched on', () => {
        const closes = points.map((p) => ({ date: p.date, price: p.price }));
        const naive = { highs: [] as string[], lows: [] as string[] };
        for (let i = 251; i < closes.length; i++) {
            const prev = closes.slice(i - 251, i).map((c) => c.price);
            if (closes[i].price > Math.max(...prev)) naive.highs.push(closes[i].date);
            if (closes[i].price < Math.min(...prev)) naive.lows.push(closes[i].date);
        }
        expect(newHighLows(closes)).toEqual(naive);
        expect(naive.highs.length).toBeGreaterThan(0);
        const def = watchSpec(watch('QQQ'), { range: 'all', interval: 'day', line: 'post', candles: false, labels });
        expect(def.markers.some((m) => m.kind === 'high52')).toBe(false);
        const withHighs = watchSpec(watch('QQQ'), { range: 'all', interval: 'day', line: 'post', candles: false, labels, markers: { high52: true } });
        expect(withHighs.markers.filter((m) => m.kind === 'high52').map((m) => m.time)).toEqual(naive.highs);
    });
});
