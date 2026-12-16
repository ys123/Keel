// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';
import en from '@/messages/en.json';

vi.mock('next/dynamic', () => ({ default: () => () => <div data-chart-canvas /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/market', useSearchParams: () => new URLSearchParams() }));
const getWatchData = vi.fn<(s: string) => Promise<unknown>>(async () => null);
vi.mock('@/lib/background/client', () => ({ getWatchData: (s: string) => getWatchData(s), saveWatchLayout: vi.fn(async () => ({ ok: true })), getIntraday: vi.fn(async () => null), getWatchDrawings: vi.fn(async () => []), saveWatchDrawing: vi.fn(async () => ({ ok: true })), deleteWatchDrawing: vi.fn(async () => ({ ok: true })), clearWatchDrawings: vi.fn(async () => ({ ok: true, removed: 0 })), saveWatchTemplate: vi.fn(async () => ({ ok: true, templates: [] })), deleteWatchTemplate: vi.fn(async () => []) }));

const getDailyBarsResult = vi.fn<(...a: unknown[]) => Promise<null>>(async () => null);
vi.mock('@/lib/market/daily-bars', async (orig) => ({ ...(await orig<object>()), getDailyBarsResult: (...a: unknown[]) => getDailyBarsResult(...a) }));

import WatchWorkspace from '@/components/chart/WatchWorkspace';
import { readLayerRefs } from '@/lib/chart/watch-layout-store';
import LayersMenu from '@/components/chart/LayersMenu';
import {
    atrArr, bollingerArr, deviationArr, distributionAmounts, drawdownArr, drawdownDaysArr, emaArr, logChannelArr, macdArr, percentileArr, rangeArr,
    rollingBetaArr, rollingReturnArr, rollingSharpeArr, rollingVolArr, rsiArr, smaArr, ttmYieldArr, type IndPoint,
} from '@/lib/chart/indicators';
import { COMPARE_KINDS, LAYERS, MAX_PANES, computeLayer, compareLayers, newLayer, paramsOf, validParam, watchLayers } from '@/lib/chart/layers';
import { DEFAULT_LAYOUT, parseWatchLayout, type LayerSetting, type WatchLayout } from '@/lib/chart/watch-layout';
import { buildSeries, type SeriesBar } from '@/lib/chart/series';
import type { WatchData } from '@/lib/chart/store';

// R69 (B261–B265): the watch page's indicator layers

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ---- the fixture: QQQ daily bars, oldest first ----
const rows = readFileSync(`${__dirname}/fixtures/QQQ.csv`, 'utf8').trim().split('\n').slice(1).map((l) => l.split(';'))
    .map(([date, open, high, low, close, volume]) => ({ date, open: +open, high: +high, low: +low, close: +close, volume: +volume }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
const qqqBars: SeriesBar[] = rows.map((r) => ({ date: r.date, open: r.open, high: r.high, low: r.low, close: r.close, divCash: 0, splitFactor: 1 }));
const pts: IndPoint[] = buildSeries(qqqBars, 0.3).map((p, i) => ({ ...p, volume: rows[i].volume }));
const close = pts.map((p) => p.price);

// ---- naive reference implementations, straight from the textbook formulas ----
const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
const sdPop = (a: number[]) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length); };
const sdSample = (a: number[]) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const refSma = (v: number[], n: number, i: number) => mean(v.slice(i - n + 1, i + 1));
function refEma(v: number[], n: number) {
    const out: number[] = new Array(v.length).fill(NaN);
    out[n - 1] = mean(v.slice(0, n));
    for (let i = n; i < v.length; i++) out[i] = out[i - 1] + (2 / (n + 1)) * (v[i] - out[i - 1]);
    return out;
}
function refWilder(x: number[], n: number, start: number) {
    const out: number[] = new Array(x.length).fill(NaN);
    out[start + n - 1] = mean(x.slice(start, start + n));
    for (let i = start + n; i < x.length; i++) out[i] = (out[i - 1] * (n - 1) + x[i]) / n;
    return out;
}
const rets = (v: number[]) => v.map((x, i) => (i ? x / v[i - 1] - 1 : NaN));
const near = (a: number, b: number, tol = 1e-4) => expect(Math.abs(a - b)).toBeLessThan(tol * Math.max(1, Math.abs(b)));
const CHECK = [300, 777, 1500, close.length - 1];

describe('B261 each indicator matches its reference to 1e-4; short data gives empty arrays', () => {
    it('SMA, EMA, 52-week range, Bollinger', () => {
        const sma = smaArr(close, 200);
        const ema = emaArr(close, 200);
        const emaRef = refEma(close, 200);
        const r = rangeArr(close, 252);
        const b = bollingerArr(close, 20, 2);
        for (const i of CHECK) {
            near(sma[i], refSma(close, 200, i));
            near(ema[i], emaRef[i]);
            near(r.hi[i], Math.max(...close.slice(i - 251, i + 1)));
            near(r.lo[i], Math.min(...close.slice(i - 251, i + 1)));
            const w = close.slice(i - 19, i + 1);
            near(b.mid[i], mean(w));
            near(b.up[i], mean(w) + 2 * sdPop(w));
            near(b.lo[i], mean(w) - 2 * sdPop(w));
        }
        expect(Number.isNaN(sma[198])).toBe(true);
    });

    it('drawdown, rolling return, rolling volatility', () => {
        const dd = drawdownArr(close);
        const rr = rollingReturnArr(close, 252);
        const rv = rollingVolArr(close, 252);
        const r = rets(close);
        for (const i of CHECK) {
            near(dd[i], (close[i] / Math.max(...close.slice(0, i + 1)) - 1) * 100);
            near(rr[i], (close[i] / close[i - 252] - 1) * 100);
            near(rv[i], sdSample(r.slice(i - 251, i + 1)) * Math.sqrt(252) * 100);
        }
    });

    it('RSI (Wilder), MACD, ATR (Wilder)', () => {
        const up = close.map((x, i) => (i ? Math.max(0, x - close[i - 1]) : 0));
        const dn = close.map((x, i) => (i ? Math.max(0, close[i - 1] - x) : 0));
        const au = refWilder(up, 14, 1);
        const ad = refWilder(dn, 14, 1);
        const rsi = rsiArr(close, 14);
        const m = macdArr(close, 12, 26, 9);
        const e12 = refEma(close, 12);
        const e26 = refEma(close, 26);
        const dif = close.map((_, i) => e12[i] - e26[i]);
        const dea = new Array(close.length).fill(NaN);
        dea[25 + 8] = mean(dif.slice(25, 34));
        for (let i = 34; i < close.length; i++) dea[i] = dea[i - 1] + 0.2 * (dif[i] - dea[i - 1]);
        const tr = pts.map((p, i) => (i ? Math.max(p.high - p.low, Math.abs(p.high - pts[i - 1].price), Math.abs(p.low - pts[i - 1].price)) : p.high - p.low));
        const atrRef = refWilder(tr, 14, 1);
        const atr = atrArr(pts, 14);
        for (const i of CHECK) {
            near(rsi[i], 100 - 100 / (1 + au[i] / ad[i]));
            near(m.dif[i], dif[i]);
            near(m.dea[i], dea[i]);
            near(m.hist[i], dif[i] - dea[i]);
            near(atr[i], atrRef[i]);
        }
    });

    it('too little history: the layer has no points (never NaN on the chart)', () => {
        const few = pts.slice(0, 30);
        for (const kind of ['sma', 'range52', 'rollret', 'rollvol', 'sharpe', 'pctile', 'dev200']) {
            const out = computeLayer(newLayer([], kind), { points: few, basis: 'post', withholding: 0.3, dividends: [], splits: [], isFund: true, from: few[0].date });
            expect(out.empty, kind).toBe('short');
            for (const l of out.lines) expect(l.data).toEqual([]);
        }
        const ok = computeLayer(newLayer([], 'rsi'), { points: pts, basis: 'price', withholding: 0.3, dividends: [], splits: [], isFund: true, from: pts[0].date });
        expect(ok.lines[0].data.every((p) => Number.isFinite(p.value))).toBe(true);
    });
});

describe('B264b the eight long-run statistics match their references', () => {
    it('log channel, distance from the 200-day, percentile, days since the high, Sharpe', () => {
        const ch = logChannelArr(close);
        const xs = close.map((_, i) => i);
        const ys = close.map(Math.log);
        const mx = mean(xs);
        const my = mean(ys);
        const b = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0);
        const a = my - b * mx;
        const res = ys.map((y, i) => y - (a + b * i));
        const sig = Math.sqrt(res.reduce((s, r) => s + r * r, 0) / (res.length - 2));
        const dev = deviationArr(close, 200);
        const pct = percentileArr(close, 1260);
        const days = drawdownDaysArr(close);
        const sh = rollingSharpeArr(close, 252);
        const r = rets(close);
        for (const i of CHECK) {
            near(ch.mid[i], Math.exp(a + b * i));
            near(ch.up2[i], Math.exp(a + b * i + 2 * sig));
            near(ch.lo1[i], Math.exp(a + b * i - sig));
            near(dev[i], (close[i] / refSma(close, 200, i) - 1) * 100);
            if (i >= 1259) near(pct[i], (close.slice(i - 1259, i + 1).filter((x) => x <= close[i]).length / 1260) * 100);
            let hi = 0;
            for (let j = 0; j <= i; j++) if (close[j] >= close[hi]) hi = j;
            expect(days[i]).toBe(i - hi);
            const w = r.slice(i - 251, i + 1);
            near(sh[i], (mean(w) / sdSample(w)) * Math.sqrt(252));
        }
    });

    it('beta and relative strength against a reference; each distribution split-adjusted; TTM rate after withholding', () => {
        // the reference: QQQ moved by a fixed wobble, so beta is not trivially 1
        const ref = close.map((x, i) => x * (1 + 0.01 * Math.sin(i / 7)));
        const beta = rollingBetaArr(close, ref, 252);
        const r = rets(close);
        const q = rets(ref);
        for (const i of CHECK) {
            const rr = r.slice(i - 251, i + 1);
            const qq = q.slice(i - 251, i + 1);
            const mr = mean(rr);
            const mq = mean(qq);
            near(beta[i], rr.reduce((s, x, j) => s + (x - mr) * (qq[j] - mq), 0) / qq.reduce((s, x) => s + (x - mq) ** 2, 0));
        }
        const refPts = pts.map((p, i) => ({ ...p, price: ref[i], trPre: ref[i], trPost: ref[i] }));
        const rs = computeLayer({ uid: 'rs-1', kind: 'rs', params: { ref: 'SPY' } }, {
            points: pts, basis: 'price', withholding: 0.3, dividends: [], splits: [], isFund: true, refs: { SPY: refPts }, from: pts[1000].date,
        });
        expect(rs.lines[0].data[0]).toEqual({ time: pts[1000].date, value: 1 });
        near(rs.lines[0].data.at(-1)!.value, (close.at(-1)! / ref.at(-1)!) / (close[1000] / ref[1000]));

        const divs = [{ date: '2020-03-20', amount: 0.4 }, { date: '2021-06-21', amount: 0.5 }];
        const splits = [{ date: '2021-01-04', ratio: 4 }];
        expect(distributionAmounts(divs, splits)).toEqual([{ time: '2020-03-20', value: 0.1 }, { time: '2021-06-21', value: 0.5 }]);

        const i = pts.findIndex((p) => p.date >= '2022-01-03');
        const ttm = ttmYieldArr(pts, [{ date: pts[i - 100].date, amount: 1 }, { date: pts[i - 10].date, amount: 2, keep: 0.9 }], [], 0.3);
        near(ttm[i], ((1 * 0.7 + 2 * 0.9) / close[i]) * 100);
    });

    it('the page reads the remembered reference (SPY) with the page, as "viewed", which stores it from then on (R54)', async () => {
        const layout: WatchLayout = { ...DEFAULT_LAYOUT, layers: [{ uid: 'beta-1', kind: 'beta', params: {} }, { uid: 'rs-1', kind: 'rs', params: { ref: 'SPY' } }, { uid: 'rs-2', kind: 'rs', params: { ref: 'IWM' } }] };
        await readLayerRefs('u1', layout);
        expect(getDailyBarsResult.mock.calls).toEqual([['SPY', undefined, { viewedBy: 'u1' }], ['IWM', undefined, { viewedBy: 'u1' }]]);
    });

    it('beta and RS wait for the reference: "loading" until its bars are on the page', () => {
        const out = computeLayer({ uid: 'beta-1', kind: 'beta', params: {} }, { points: pts, basis: 'post', withholding: 0.3, dividends: [], splits: [], isFund: true, from: pts[0].date });
        expect(out.empty).toBe('loading');
        expect(paramsOf({ kind: 'beta', params: {} }).ref).toBe('SPY');
    });
});

// ---- components ----
const days = rows.slice(-800);
const watch = (symbol: string, over: Partial<WatchData> = {}): WatchData => ({
    symbol, isFund: true, points: buildSeries(qqqBars.slice(-800), 0.3), withholding: 0.3, keptCount: 0, dividends: [], splits: [], events: [], earnings: [],
    source: 'tiingo', lastDate: days.at(-1)!.date, fetchedAt: '2026-12-09T00:00:00Z', stale: false, ...over,
});
let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode, messages: typeof zh = zh) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={messages} timeZone="UTC">{ui}</NextIntlClientProvider>));
const click = (el: Element | null) => act(() => { (el as HTMLElement).click(); });
const typeInto = (el: Element | null, value: string) => act(() => {
    const input = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
});
const submit = (el: Element | null) => act(() => { (el as HTMLFormElement).requestSubmit(); });

beforeEach(() => {
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: () => true });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    getWatchData.mockClear();
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.useRealTimers();
});

describe('B263 at most four panes', () => {
    it('the fifth pane is refused with "最多 4 个副图，先关一个"', async () => {
        let got: LayerSetting[] = [];
        let layers: LayerSetting[] = [];
        for (const k of ['rsi', 'macd', 'atr', 'drawdown']) layers = [...layers, newLayer(layers, k)];
        await render(<LayersMenu layers={layers} onChange={(l) => { got = l; }} compare={false} pays volume />);
        await click(document.querySelector('[data-layers-button]'));
        // a line on the price still fits
        await click(document.querySelector('[data-layer-toggle="bollinger"]'));
        expect(got.map((l) => l.kind)).toContain('bollinger');
        got = [];
        await click(document.querySelector('[data-layer-toggle="rollvol"]'));
        expect(got).toEqual([]);
        expect(document.querySelector('[data-layers-note]')!.textContent).toBe(`最多 ${MAX_PANES} 个副图，先关一个`);
    });
});

describe('B264a one tick box, one indicator; two SMAs keep their own parameters', () => {
    it('two SMA rows, each with its own gear; changing one leaves the other', async () => {
        let got: LayerSetting[] = [];
        const layers: LayerSetting[] = [{ uid: 'sma-1', kind: 'sma', params: { n: 50 } }, { uid: 'sma-2', kind: 'sma', params: { n: 200 } }];
        await render(<LayersMenu layers={layers} onChange={(l) => { got = l; }} compare={false} pays volume />);
        await click(document.querySelector('[data-layers-button]'));
        expect(document.querySelectorAll('[data-layer-row="sma"]')).toHaveLength(2);
        // every catalogue row is one indicator: one tick box per row
        for (const d of LAYERS) expect(document.querySelectorAll(`[data-layer-row="${d.kind}"] [data-layer-toggle]`).length).toBeGreaterThanOrEqual(1);
        await click(document.querySelector('[data-layer-gear="sma-2"]'));
        await typeInto(document.querySelector('[data-layer-params="sma-2"] [data-param="n"]'), '150');
        await submit(document.querySelector('[data-layer-params="sma-2"]'));
        expect(got).toEqual([{ uid: 'sma-1', kind: 'sma', params: { n: 50 } }, { uid: 'sma-2', kind: 'sma', params: { n: 150 } }]);
        // "add another" makes a third, with the default
        await click(document.querySelector('[data-layer-add="sma"]'));
        expect(got.at(-1)).toEqual({ uid: 'sma-3', kind: 'sma', params: { n: 200 } });
    });

    it('a parameter outside its range is refused', async () => {
        expect(validParam('rsi', 'n', '1')).toBeNull();
        expect(validParam('rsi', 'n', '101')).toBeNull();
        expect(validParam('rsi', 'n', '21')).toBe(21);
        let got: LayerSetting[] | null = null;
        await render(<LayersMenu layers={[{ uid: 'rsi-1', kind: 'rsi', params: { n: 14 } }]} onChange={(l) => { got = l; }} compare={false} pays volume />);
        await click(document.querySelector('[data-layers-button]'));
        await click(document.querySelector('[data-layer-gear="rsi-1"]'));
        await typeInto(document.querySelector('[data-param="n"]'), '500');
        await submit(document.querySelector('[data-layer-params="rsi-1"]'));
        expect(got).toBeNull();
        expect(document.querySelector('[data-param="n"]')!.getAttribute('aria-invalid')).toBe('true');
    });
});

describe('B264 the layers are remembered', () => {
    it('ticking RSI and setting SMA to 150 saves both in watchLayout.layers; the saved layout brings them back', async () => {
        vi.useFakeTimers();
        const save = vi.fn<(l: WatchLayout) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
        const layout: WatchLayout = { ...DEFAULT_LAYOUT, mode: 'single', layers: [{ uid: 'sma-1', kind: 'sma', params: { n: 200 } }] };
        await render(<WatchWorkspace context="market" data={watch('QQQ')} layout={layout} save={save} />);
        expect(document.querySelector('[data-layers-button]')!.textContent).toContain('图层 · 1');
        await click(document.querySelector('[data-layers-button]'));
        await click(document.querySelector('[data-layer-toggle="rsi"]'));
        await click(document.querySelector('[data-layer-gear="sma-1"]'));
        await typeInto(document.querySelector('[data-layer-params="sma-1"] [data-param="n"]'), '150');
        await submit(document.querySelector('[data-layer-params="sma-1"]'));
        await act(async () => { vi.advanceTimersByTime(600); });
        const saved = save.mock.calls.at(-1)![0];
        expect(saved.layers).toEqual([{ uid: 'sma-1', kind: 'sma', params: { n: 150 } }, { uid: 'rsi-1', kind: 'rsi', params: { n: 14 } }]);
        // what the server keeps (parseWatchLayout) is what the next page view renders
        const back = parseWatchLayout(JSON.parse(JSON.stringify(saved)))!;
        expect(back.layers).toEqual(saved.layers);
        act(() => root.unmount());
        root = createRoot(host);
        await render(<WatchWorkspace context="market" data={watch('QQQ')} layout={back} save={save} />);
        expect(document.querySelector('[data-layers-button]')!.textContent).toContain('图层 · 2');
        // SMA 150 is drawn on the price: its legend line shows the parameter
        expect(document.querySelector('[data-legend="sma"]')!.textContent).toContain('均线 SMA 150');
        // no data request for any of this (B262: worked out in the browser)
        expect(getWatchData).not.toHaveBeenCalled();
    });

    it('beta asks for SPY once, from the click (never on page load)', async () => {
        const layout: WatchLayout = { ...DEFAULT_LAYOUT, mode: 'single', layers: [] };
        await render(<WatchWorkspace context="market" data={watch('QQQ')} layout={layout} save={async () => ({ ok: true })} />);
        expect(getWatchData).not.toHaveBeenCalled();
        await click(document.querySelector('[data-layers-button]'));
        await act(async () => { (document.querySelector('[data-layer-toggle="beta"]') as HTMLElement).click(); });
        expect(getWatchData).toHaveBeenCalledTimes(1);
        expect(getWatchData).toHaveBeenCalledWith('SPY');
    });
});

describe('B265 compare mode', () => {
    it('only drawdown and the rolling statistics can be ticked; the rest are greyed with the reason', async () => {
        await render(<LayersMenu layers={[]} onChange={() => {}} compare pays volume />);
        await click(document.querySelector('[data-layers-button]'));
        expect(document.querySelector('[data-compare-only]')!.textContent).toBe('对比模式只看回撤和滚动统计');
        const enabled = [...document.querySelectorAll<HTMLInputElement>('[data-layer-toggle]')].filter((i) => !i.disabled).map((i) => i.dataset.layerToggle);
        expect(enabled.sort()).toEqual([...COMPARE_KINDS].sort());
        expect(COMPARE_KINDS.sort()).toEqual(['drawdown', 'rollret', 'rollvol']);
        expect(document.querySelector('[data-layer-row="rsi"]')!.getAttribute('title')).toBe('对比模式只看回撤和滚动统计');
    });

    it('one line per symbol; other remembered layers are left out (not deleted)', () => {
        const a = buildSeries(qqqBars.slice(-600), 0.3);
        const b = a.map((p) => ({ ...p, trPost: p.trPost * 1.1 }));
        const shown = a.slice(-250).map((p) => p.date);
        const outs = compareLayers([newLayer([], 'drawdown'), newLayer([], 'rsi')], [{ symbol: 'QQQ', points: a, shown }, { symbol: 'X', points: b, shown }], 'day');
        expect(outs).toHaveLength(1);
        expect(outs[0].lines.map((l) => l.key)).toEqual(['QQQ', 'X']);
        expect(outs[0].lines.map((l) => l.colorIndex)).toEqual([0, 1]);
    });
});

describe('the lines on the price sit on the shown line', () => {
    it('an SMA of the after-tax line is scaled with the window like the line itself', () => {
        const shown = pts.slice(-250).map((p) => p.date);
        const p0 = pts.at(-250)!;
        const scale = p0.price / p0.trPost;
        const [out] = watchLayers([newLayer([], 'sma')], { points: pts, basis: 'post', withholding: 0.3, dividends: [], splits: [], isFund: true, shown, interval: 'day', scale, priceShown: false });
        const sma = smaArr(pts.map((p) => p.trPost), 200);
        near(out.lines[0].data.at(-1)!.value, sma.at(-1)! * scale);
        expect(out.lines[0].data[0].time).toBe(shown[0]);
    });

    it('every layer id has a name and an info in zh and en (R80.1)', () => {
        for (const d of LAYERS) for (const m of [zh, en] as const) {
            const e = (m.WatchLayers as Record<string, { name?: string; info?: string }>)[d.kind];
            expect(e?.name, `${d.kind} name`).toBeTruthy();
            expect(e?.info, `${d.kind} info`).toMatch(m === zh ? /历史数字，不是预测。$/ : /Historical numbers, not a forecast\.$/);
        }
    });
});
