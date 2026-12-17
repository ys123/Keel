// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';
import en from '@/messages/en.json';

vi.mock('next/dynamic', () => ({ default: () => () => <div data-chart-canvas /> }));
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push, replace() {} }), usePathname: () => '/market', useSearchParams: () => new URLSearchParams() }));
const searchStocks = vi.fn(async (q: string) => [{ symbol: `${q.toUpperCase()}X`, name: 'Found Inc', exchange: 'US', type: 'ETF', isInWatchlist: false }]);
vi.mock('@/lib/background/client', () => ({
    getWatchData: vi.fn(async () => null), saveWatchLayout: vi.fn(async () => ({ ok: true })), getIntraday: vi.fn(async () => null),
    getWatchDrawings: vi.fn(async () => []), saveWatchDrawing: vi.fn(async () => ({ ok: true })), deleteWatchDrawing: vi.fn(async () => ({ ok: true })),
    clearWatchDrawings: vi.fn(async () => ({ ok: true, removed: 0 })), saveWatchTemplate: vi.fn(async () => ({ ok: true, templates: [] })), deleteWatchTemplate: vi.fn(async () => []),
    getGridPage: vi.fn(async () => null), getFundamentalSeries: vi.fn(async () => null), getCompanyRelations: vi.fn(async () => null),
    searchStocks: (q: string) => searchStocks(q),
}));
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());

import WatchWorkspace from '@/components/chart/WatchWorkspace';
import MarketSearch from '@/components/market/MarketSearch';
import { LAYERS } from '@/lib/chart/layers';
import { SHORTCUTS, shortcutFor } from '@/lib/chart/shortcuts';
import { DEFAULT_LAYOUT, parseWatchLayout, type WatchLayout } from '@/lib/chart/watch-layout';
import { layoutFromQuery, parseView, queryOf } from '@/lib/chart/watch-url';
import { buildSeries, type SeriesBar } from '@/lib/chart/series';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import type { WatchData } from '@/lib/chart/store';
import { writeDrawing } from '@/lib/chart/drawings-store';
import { connectToDatabase } from '@/database/mongoose';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';

// R80 (B300–B308): the watch page's explanations and details

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const guide = readFileSync(join(__dirname, '../docs/USER_GUIDE.md'), 'utf8');

const days: string[] = [];
for (let d = '2024-01-02'; days.length < 300; d = addDays(d, 1)) if (isTradingDay(d)) days.push(d);
const bars: SeriesBar[] = days.map((date, i) => ({ date, open: 100, high: 101, low: 99, close: 100 + i / 10, divCash: 0, splitFactor: 1 }));
const watch = (symbol: string, over: Partial<WatchData> = {}): WatchData => ({
    symbol, isFund: true, points: buildSeries(bars, 0.3), withholding: 0.3, keptCount: 0, dividends: [], splits: [], events: [], earnings: [],
    source: 'tiingo', lastDate: days.at(-1)!, fetchedAt: '2026-12-09T00:00:00Z', stale: false, ...over,
});

let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{ui}</NextIntlClientProvider>));
const key = (k: string, target: EventTarget = window) => act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });

beforeEach(() => {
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

describe('B300 / B301 every layer explained', () => {
    it('each layer has a zh and en (i) with the four parts, and a guide section with a formula and defaults', () => {
        for (const d of LAYERS) {
            const z = (zh.WatchLayers as Record<string, { info?: string }>)[d.kind]?.info;
            const e = (en.WatchLayers as Record<string, { info?: string }>)[d.kind]?.info;
            expect(z, d.kind).toBeTruthy();
            expect(e, d.kind).toBeTruthy();
            for (const part of ['是什么', '怎么算', '怎么读', '历史数字，不是预测']) expect(z, `${d.kind}: ${part}`).toContain(part);
            const at = guide.indexOf(`{#layer-${d.kind}}`);
            expect(at, d.kind).toBeGreaterThan(-1);
            const section = guide.slice(at, guide.indexOf('\n####', at + 1));
            expect(section, d.kind).toContain('**公式**');
            expect(section, d.kind).toMatch(/默认参数|没有参数|参数：无/);
        }
        expect(guide).toContain('{#formula-watch-layers}');
        expect(guide).toMatch(/无风险利率\*\*固定取 0\*\*/);
        expect(guide.slice(guide.indexOf('{#layer-logchannel}'), guide.indexOf('{#layer-logchannel}') + 600)).toMatch(/可见区间|全部历史/);
    });
});

describe('B303 one line under the chart', () => {
    it('line type, withholding, ledger count and date visible; the long sentence behind (i); stale in the warning colour', async () => {
        await render(<WatchWorkspace context="stock" data={watch('QQQ', { keptCount: 2, stale: true })} layout={{ ...DEFAULT_LAYOUT, stockMode: 'single' }} save={async () => ({ ok: true })} drawings={[]} />);
        const lines = document.querySelectorAll('[data-caption]');
        expect(lines).toHaveLength(1);
        const text = lines[0].textContent!;
        expect(text).toContain('税后总回报');
        expect(text).toContain('30% 预扣');
        expect(text).toContain('2 笔按账本');
        expect(text).toContain(days.at(-1)!);
        expect(text).not.toContain('其余按预扣率');
        expect(document.querySelector('[data-caption] [data-source]')!.className).toContain('text-warn');
        expect(lines[0].querySelector('[data-infotip]')).not.toBeNull();
    });

    it('compare starts the line with what is compared', async () => {
        await render(<WatchWorkspace context="market" data={watch('QQQI')} peers={[watch('QQQ')]} layout={DEFAULT_LAYOUT} save={async () => ({ ok: true })} drawings={[]} />);
        expect(document.querySelector('[data-caption]')!.getAttribute('data-caption')).toBe('compare');
        expect(document.querySelector('[data-caption]')!.textContent).toMatch(/^对比 · 起点归一到 0%/);
    });
});

describe('B304 the shortcut list', () => {
    it('"?" opens it; every registered key is listed once, every listed key does something', async () => {
        await render(<WatchWorkspace context="market" data={watch('QQQI')} layout={{ ...DEFAULT_LAYOUT, mode: 'single' }} save={async () => ({ ok: true })} drawings={[]} />);
        expect(document.querySelector('[data-shortcuts-sheet]')).toBeNull();
        await key('?');
        const sheet = document.querySelector('[data-shortcuts-sheet]')!;
        expect(sheet).not.toBeNull();
        expect([...sheet.querySelectorAll('[data-shortcut]')].map((e) => e.getAttribute('data-shortcut'))).toEqual(SHORTCUT_ORDER());
        for (const s of SHORTCUTS) for (const k of s.keys) expect(shortcutFor({ key: k, target: window, ctrlKey: false, metaKey: false, altKey: false })).toBe(s.action);
        // each action has a handler: the files that read shortcutFor handle every action
        const handlers = ['components/chart/WatchWorkspace.tsx', 'components/chart/PriceChart.tsx', 'components/chart/GridView.tsx'].map((f) => readFileSync(join(__dirname, '..', f), 'utf8')).join('\n');
        for (const s of SHORTCUTS) expect(handlers, s.action).toMatch(s.action.startsWith('mode:') ? /startsWith\('mode:'\)/ : new RegExp(`'${s.action}'`));
        // the guide's table lists the same keys
        const table = guide.slice(guide.indexOf('{#watch-shortcuts}'), guide.indexOf('{#market}'));
        for (const s of SHORTCUTS) expect(table, s.label).toContain(`\`${s.label}\``);
        const input = document.createElement('input');
        document.body.appendChild(input);
        expect(shortcutFor({ key: '?', target: input, ctrlKey: false, metaKey: false, altKey: false })).toBeNull();
    });
});
const SHORTCUT_ORDER = () => ['modes', 'drawing', 'grid', 'other'].flatMap((g) => SHORTCUTS.filter((s) => s.group === g).map((s) => s.action));

describe('B305 subtitles', () => {
    it('Market.sub has the new text and sits in the title\'s (i); Chart.watchSub is gone', () => {
        expect(zh.Market.sub).toBe('长周期走势、指标、画线和多图。这里只看，不下单，也不做提醒和推送。');
        expect((zh.Chart as Record<string, unknown>).watchSub).toBeUndefined();
        expect((en.Chart as Record<string, unknown>).watchSub).toBeUndefined();
        const page = readFileSync(join(__dirname, '../app/(root)/market/page.tsx'), 'utf8');
        expect(page).toMatch(/<InfoTip[^>]*>\{t\('sub'\)\}<\/InfoTip>/);
        expect(readFileSync(join(__dirname, '../app/(root)/stocks/[symbol]/page.tsx'), 'utf8')).not.toContain('watchSub');
    });
});

describe('B306 recently viewed in the search box', () => {
    const recent = ['QQQI', 'QQQ', 'SPYI', 'NVDA', 'AAPL', 'SPCX', 'JEPQ', 'MSFT', 'TSLA'];
    it('focused and empty: the last eight; ↓ ↑ pick, Enter opens the watch view, Esc closes', async () => {
        push.mockClear();
        await render(<MarketSearch recent={recent} />);
        const input = document.querySelector<HTMLInputElement>('[data-market-search-input]')!;
        await act(async () => { input.focus(); input.dispatchEvent(new FocusEvent('focus', { bubbles: true })); });
        expect(document.querySelector('[data-market-search-menu]')!.getAttribute('data-market-search-menu')).toBe('recent');
        expect([...document.querySelectorAll('[data-market-search-row]')].map((e) => e.getAttribute('data-market-search-row'))).toEqual(recent.slice(0, 8));
        await key('ArrowDown', input);
        await key('ArrowDown', input);
        await key('ArrowUp', input);
        expect(document.querySelector('[aria-selected="true"]')!.getAttribute('data-market-search-row')).toBe('QQQ');
        await key('Enter', input);
        expect(push).toHaveBeenCalledWith('/stocks/QQQ?view=watch');
    });

    it('nothing viewed yet: says so; typing turns the list into results', async () => {
        vi.useFakeTimers();
        await render(<MarketSearch recent={[]} />);
        const input = document.querySelector<HTMLInputElement>('[data-market-search-input]')!;
        await act(async () => { input.focus(); input.dispatchEvent(new FocusEvent('focus', { bubbles: true })); });
        expect(document.querySelector('[data-market-search-empty]')!.textContent).toBe('还没有看过的代码。');
        await act(async () => {
            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
            set.call(input, 'ab');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => { await vi.advanceTimersByTimeAsync(350); });
        expect(searchStocks).toHaveBeenCalledWith('ab');
        expect(document.querySelector('[data-market-search-menu]')!.getAttribute('data-market-search-menu')).toBe('results');
        expect(document.querySelector('[data-market-search-row]')!.getAttribute('data-market-search-row')).toBe('ABX');
        await key('Escape', input);
        expect(document.querySelector('[data-market-search-menu]')).toBeNull();
    });
});

describe('B308 a link restores the view', () => {
    const base: WatchLayout = { ...DEFAULT_LAYOUT, mode: 'single', symbol: 'QQQI' };
    it('/market?s=QQQ&mode=grid&range=10y: the grid over ten years; nothing else changes', () => {
        const { layout, fromUrl } = layoutFromQuery(base, { s: 'QQQ', mode: 'grid', range: '10y' });
        expect(fromUrl).toBe(true);
        expect(layout.mode).toBe('grid');
        expect(layout.grid.range).toBe('10y');
        expect(layout.symbol).toBe('QQQ'); // the single chart a cell or Esc goes back to
        // the grid's range survives the layout check (it used to fall back to 1y)
        expect(parseWatchLayout(layout)!.grid.range).toBe('10y');
    });
    it('compare symbols, range, interval and line; a bad value is ignored on its own', () => {
        const { layout, page } = layoutFromQuery(base, { s: 'qqq,qqqi', mode: 'compare', range: '5y', iv: 'day', line: 'nonsense', p: '3' });
        expect(layout).toMatchObject({ mode: 'compare', compare: ['QQQ', 'QQQI'], range: '5y', interval: 'day', line: base.line });
        expect(page).toBe(2);
        expect(layoutFromQuery(base, {}).fromUrl).toBe(false);
        expect(layoutFromQuery(base, { mode: 'bogus' }).layout.mode).toBe('single');
    });
    it('review: reloading the page\'s own address (it only repeats the stored view) keeps saving changes', () => {
        // The page wrote its own view into the address; a reload brings it back: not a link to another view
        const stored: WatchLayout = { ...DEFAULT_LAYOUT, mode: 'compare', range: '5y' };
        const own = Object.fromEntries(new URLSearchParams(queryOf(stored, { symbols: ['QQQI', 'QQQ', 'SCHD'] })));
        expect(layoutFromQuery(stored, own, ['QQQI', 'QQQ', 'SCHD']).fromUrl).toBe(false);
        const single: WatchLayout = { ...DEFAULT_LAYOUT, mode: 'single', range: '10y' };
        expect(layoutFromQuery(single, Object.fromEntries(new URLSearchParams(queryOf(single, { symbols: ['QQQI'] }))), ['QQQI', 'QQQ']).fromUrl).toBe(false);
        // Another view is still "this time only"
        expect(layoutFromQuery(stored, { ...own, range: '10y' }, ['QQQI', 'QQQ', 'SCHD']).fromUrl).toBe(true);
        expect(layoutFromQuery(stored, { ...own, s: 'SPY,QQQ' }, ['QQQI', 'QQQ', 'SCHD']).fromUrl).toBe(true);
    });
    it('the address written for a view reads back to the same view', () => {
        const l: WatchLayout = { ...base, mode: 'grid', grid: { source: 'iwm', sort: 'maxDd', dir: 'asc', size: 3, range: '10y' } };
        const q = queryOf(l, { symbols: [], page: 2 });
        expect(q).toBe('mode=grid&range=10y&src=iwm&sort=maxDd&dir=asc&p=3');
        const back = layoutFromQuery(base, Object.fromEntries(new URLSearchParams(q)));
        expect(back.layout.grid).toEqual(l.grid);
        expect(back.page).toBe(2);
        expect(queryOf({ ...base, mode: 'compare', range: '5y' }, { symbols: ['QQQI', 'QQQ'] })).toBe('s=QQQI,QQQ&mode=compare&range=5y&iv=day&line=post');
    });
    it('the page follows the view in the address, and a link-opened view is not saved', async () => {
        const save = vi.fn(async () => ({ ok: true as const }));
        window.history.replaceState(null, '', '/market?mode=single&s=QQQI');
        await render(<WatchWorkspace context="market" data={watch('QQQI')} peers={[watch('QQQ')]} layout={base} persist={false} save={save} drawings={[]} />);
        expect(window.location.search).toBe('?s=QQQI&mode=single&range=1y&iv=day&line=post');
        await key('2');
        expect(window.location.search).toBe('?s=QQQI,QQQ&mode=compare&range=1y&iv=day&line=post');
        await act(async () => { await new Promise((r) => setTimeout(r, 600)); });
        expect(save).not.toHaveBeenCalled();
    });
    it('only a /market or watch-view address is kept as a note\'s view', () => {
        expect(parseView('/market?s=QQQ&mode=compare')).toBe('/market?s=QQQ&mode=compare');
        expect(parseView('/stocks/NVDA?view=watch')).toBe('/stocks/NVDA?view=watch');
        expect(parseView('https://evil.example/market?x')).toBeNull();
        expect(parseView('//evil.example/market?x')).toBeNull();
        expect(parseView('/market?s=<script>')).toBeNull();
    });
});

describe('B308 a note keeps the view it was written in', () => {
    beforeAll(startMemoryDb);
    afterAll(stopMemoryDb);
    beforeEach(clearMemoryDb);
    it('stored on the first save; editing the text keeps it', async () => {
        const note = { id: 'dnote01', symbol: 'NVDA', kind: 'text', basis: 'post', points: [{ time: days[10], price: 100 }], text: '回撤到 -35%' };
        await writeDrawing('u1', { ...note, view: '/market?s=NVDA&mode=single&range=1y' });
        await writeDrawing('u1', { ...note, text: '改过', view: '/market?s=NVDA&mode=grid' });
        const db = await connectToDatabase();
        const row = await db.connection.db!.collection('behavior_events').findOne({ userId: 'u1', type: 'watch_note' });
        expect(row!.data).toMatchObject({ symbol: 'NVDA', text: '改过', view: '/market?s=NVDA&mode=single&range=1y' });
    });
});
