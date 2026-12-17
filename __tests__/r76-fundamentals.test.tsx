// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';

vi.mock('next/dynamic', () => ({ default: () => () => <div data-chart-canvas /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/market', useSearchParams: () => new URLSearchParams() }));
const h = vi.hoisted(() => ({ getFundamentalSeries: vi.fn<(s: string) => Promise<unknown>>(async () => ({ ok: false, reason: 'no-data' })), key: 'TESTKEY' }));
vi.mock('@/lib/background/client', () => ({
    getWatchData: vi.fn(async () => null), saveWatchLayout: vi.fn(async () => ({ ok: true })), getIntraday: vi.fn(async () => null),
    getWatchDrawings: vi.fn(async () => []), saveWatchDrawing: vi.fn(async () => ({ ok: true })), deleteWatchDrawing: vi.fn(async () => ({ ok: true })),
    clearWatchDrawings: vi.fn(async () => ({ ok: true, removed: 0 })), getFundamentalSeries: (s: string) => h.getFundamentalSeries(s),
}));
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('@/lib/secrets/api-keys', () => ({ getApiKey: vi.fn(async () => h.key) }));
vi.mock('@/lib/actions/finnhub.actions', () => ({ isUsEtp: vi.fn(async (s: string) => s === 'QQQ') }));

import WatchWorkspace from '@/components/chart/WatchWorkspace';
import { computeLayer, LAYERS, newLayer, watchLayers } from '@/lib/chart/layers';
import { DEFAULT_LAYOUT, type WatchLayout } from '@/lib/chart/watch-layout';
import { buildSeries, type SeriesBar } from '@/lib/chart/series';
import type { IndPoint } from '@/lib/chart/indicators';
import type { WatchData } from '@/lib/chart/store';
import {
    addDays, buildFundamentals, dpsTtmArr, epsTtmArr, parseEarnings, parseQuarterly, peTtmArr, revenueTtmArr, sharesArr, type FundPoint, type FundamentalSeries,
} from '@/lib/fundamentals/series';
import { loadFundamentals, readStoredFundamentals } from '@/lib/fundamentals/store';
import { readLayerFundamentals } from '@/lib/chart/watch-layout-store';
import { resetFundamentalsCache } from '@/lib/actions/fundamentals.actions';
import { connectToDatabase } from '@/database/mongoose';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';

// R76 (B288–B290): a stock's fundamentals on the watch chart

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Alpha Vantage answers in their real shape (fields cut down), quarters newest first as AV sends them
const q = (period: string, reported: string, eps: string, time = 'post-market') => ({ fiscalDateEnding: period, reportedDate: reported, reportedEPS: eps, estimatedEPS: '1', reportTime: time });
const EARNINGS = {
    symbol: 'IBM',
    quarterlyEarnings: [
        q('2026-09-30', '2026-10-22', '2.50'),
        q('2026-06-30', '2026-07-23', '2.00', 'pre-market'),
        q('2026-03-31', '2026-04-22', '1.50'),
        q('2025-12-31', '2026-01-28', '3.00'),
        q('2025-09-30', '2025-10-22', '1.00'),
        q('2025-06-30', '2025-07-23', 'None'),
    ],
};
const report = (period: string, field: string, value: string) => ({ fiscalDateEnding: period, reportedCurrency: 'USD', [field]: value });
const INCOME = { symbol: 'IBM', quarterlyReports: ['2026-09-30', '2026-06-30', '2026-03-31', '2025-12-31', '2025-09-30'].map((p, i) => report(p, 'totalRevenue', String(100 - i * 10))) };
// 2025-03-31 has no EARNINGS row: public at the quarter end + 90 days
const BALANCE = { symbol: 'IBM', quarterlyReports: [report('2026-09-30', 'commonStockSharesOutstanding', '900'), report('2026-06-30', 'commonStockSharesOutstanding', '950'), report('2025-03-31', 'commonStockSharesOutstanding', '1000')] };

describe('parsing Alpha Vantage', () => {
    it('EPS: public from the report day before the open, the next day after the close; "None" is skipped', () => {
        const eps = parseEarnings(EARNINGS);
        expect(eps.map((e) => [e.period, e.date, e.value])).toEqual([
            ['2025-09-30', '2025-10-23', 1], ['2025-12-31', '2026-01-29', 3], ['2026-03-31', '2026-04-23', 1.5], ['2026-06-30', '2026-07-23', 2], ['2026-09-30', '2026-10-23', 2.5],
        ]);
    });
    it('revenue and shares take the same quarter\'s EPS date, else the quarter end + 90 days', () => {
        const eps = parseEarnings(EARNINGS);
        const shares = parseQuarterly(BALANCE, 'commonStockSharesOutstanding', eps);
        expect(shares.map((s) => [s.period, s.date])).toEqual([['2025-03-31', addDays('2025-03-31', 90)], ['2026-06-30', '2026-07-23'], ['2026-09-30', '2026-10-23']]);
        expect(parseQuarterly(INCOME, 'totalRevenue', eps).find((r) => r.period === '2026-09-30')?.date).toBe('2026-10-23');
        expect(buildFundamentals('ibm', { earnings: {}, income: null, balance: null }, 'x')).toBeNull();
    });
});

// Trading days around the reports
const dates = ['2026-04-22', '2026-04-23', '2026-07-22', '2026-07-23', '2026-10-22', '2026-10-23', '2026-10-26'];
const eps = parseEarnings(EARNINGS);

describe('B289 no future data: each day uses only the EPS public by then', () => {
    it('TTM EPS steps on the day the report counts from, not on the quarter end', () => {
        const ttm = epsTtmArr(dates, eps);
        // 2026-04-22: the Q1 report comes after the close; the four public quarters are 2025-06 (None, skipped) … too few
        expect(ttm[0]).toBeNaN();
        // 2026-04-23: Q3'25 1 + Q4'25 3 + Q1'26 1.5 — still only three quarters with numbers
        expect(ttm[1]).toBeNaN();
        // 2026-07-22: same three; 2026-07-23 (pre-market report): + Q2'26 2 = 7.5
        expect(ttm[2]).toBeNaN();
        expect(ttm[3]).toBe(7.5);
        // 2026-10-22: the Q3 report is after the close, so the day still has 7.5; from 2026-10-23: 3 + 1.5 + 2 + 2.5 = 9
        expect(ttm[4]).toBe(7.5);
        expect(ttm[5]).toBe(9);
        expect(ttm[6]).toBe(9);
    });
    it('P/E = close ÷ TTM EPS public that day; changes on the report day, not before', () => {
        const pts = dates.map((date) => ({ date, price: 90 }));
        const pe = peTtmArr(pts, eps);
        expect(pe[4]).toBeCloseTo(90 / 7.5, 10);
        expect(pe[5]).toBeCloseTo(10, 10);
    });
    it('TTM EPS ≤ 0 draws nothing; a gap of a missing quarter draws nothing', () => {
        const neg: FundPoint[] = ['2026-03-31', '2026-06-30', '2026-09-30', '2026-12-31'].map((period, i) => ({ period, date: addDays(period, 30), value: i === 3 ? -5 : 1 }));
        const pe = peTtmArr([{ date: '2027-02-15', price: 50 }, { date: '2026-12-15', price: 50 }].reverse(), neg);
        expect(pe[0]).toBeNaN(); // 2026-12-15: only three quarters
        expect(pe[1]).toBeNaN(); // 2027-02-15: 1 + 1 + 1 − 5 < 0
        const gap: FundPoint[] = ['2025-06-30', '2025-09-30', '2026-03-31', '2026-06-30'].map((period) => ({ period, date: addDays(period, 30), value: 1 }));
        expect(epsTtmArr(['2026-12-01'], gap)[0]).toBeNaN();
    });
    it('a restated quarter replaces the old number only from its own public date', () => {
        const rows: FundPoint[] = [
            ...['2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30'].map((period) => ({ period, date: addDays(period, 30), value: 1 })),
            { period: '2026-09-30', date: '2026-12-01', value: 2 },
        ];
        // two rows with one period: uniq keeps the later one in parsing; here the walk sees both
        expect(revenueTtmArr(['2026-11-15', '2026-12-02'], rows)).toEqual([4, 5]);
    });
    it('revenue TTM and shares step with their own public dates', () => {
        const f = buildFundamentals('IBM', { earnings: EARNINGS, income: INCOME, balance: BALANCE }, 'x')!;
        expect(revenueTtmArr(['2026-10-22', '2026-10-23'], f.revenue)).toEqual([90 + 80 + 70 + 60, 100 + 90 + 80 + 70]);
        expect(sharesArr(['2025-06-01', '2025-06-30', '2026-07-22', '2026-07-23'], f.shares)).toEqual([NaN, 1000, 1000, 950]);
    });
    it('dividends per share: 365 days of ex-dates, split-adjusted, only after a full year of history', () => {
        const days = ['2025-01-02', '2025-06-02', '2026-01-02', '2026-03-02', '2026-06-02'];
        const d = dpsTtmArr(days.map((date) => ({ date })), [{ date: '2025-05-01', amount: 1 }, { date: '2026-02-01', amount: 2 }], [{ date: '2025-12-01', ratio: 2 }]);
        expect(d[0]).toBeNaN();
        expect(d[1]).toBeNaN();
        expect(d[2]).toBeCloseTo(0.5, 10); // the 2025-05-01 dollar, halved by the 2:1 split
        expect(d[3]).toBeCloseTo(2.5, 10);
        expect(d[4]).toBeCloseTo(2, 10); // 2025-05-01 dropped out of the year
    });
});

// ---- the layers ----
const bars: SeriesBar[] = dates.map((date) => ({ date, open: 90, high: 91, low: 89, close: 90, divCash: 0, splitFactor: 1 }));
const pts: IndPoint[] = buildSeries(bars, 0.3);
const series = (): FundamentalSeries => buildFundamentals('IBM', { earnings: EARNINGS, income: INCOME, balance: BALANCE }, '2026-12-16T00:00:00Z')!;
const ctx = { points: pts, basis: 'post' as const, withholding: 0.3, dividends: [], splits: [], isFund: false, from: pts[0].date };

describe('the four fundamentals layers', () => {
    it('are four separate tick boxes in the fundamentals group, stocks only, one pane each (B264a)', () => {
        const fund = LAYERS.filter((d) => d.group === 'fund');
        expect(fund.map((d) => d.kind)).toEqual(['pe', 'shares', 'revenue', 'dps']);
        expect(fund.every((d) => d.stock && d.where === 'pane' && !d.multi)).toBe(true);
    });
    it('P/E is worked out on the price whatever the line type; why a layer is empty', () => {
        const pe = computeLayer({ uid: 'pe-1', kind: 'pe', params: {} }, { ...ctx, fundamentals: { ok: true, series: series() } });
        expect(pe.lines).toHaveLength(1);
        expect(pe.lines[0].data.at(-1)).toEqual({ time: '2026-10-26', value: 10 });
        expect(computeLayer({ uid: 'pe-1', kind: 'pe', params: {} }, ctx).empty).toBe('fundLoading');
        expect(computeLayer({ uid: 'pe-1', kind: 'pe', params: {} }, { ...ctx, fundamentals: { ok: false, reason: 'no-key' } }).empty).toBe('fundNoKey');
        expect(computeLayer({ uid: 'pe-1', kind: 'pe', params: {} }, { ...ctx, isFund: true, fundamentals: { ok: true, series: series() } }).empty).toBe('stockOnly');
        expect(computeLayer({ uid: 'dps-1', kind: 'dps', params: {} }, ctx).empty).toBe('payerOnly');
    });
    it('only the ticked one is drawn: P/E alone gives one pane, not shares and revenue too', () => {
        const outs = watchLayers([newLayer([], 'pe')], { ...ctx, fundamentals: { ok: true, series: series() }, shown: dates, interval: 'day', scale: 1, priceShown: false });
        expect(outs.map((o) => o.kind)).toEqual(['pe']);
    });
});

// ---- B290: the weekly store ----
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fetchMock = vi.fn(async (url: string) => {
    const fn = new URL(url).searchParams.get('function');
    return json(fn === 'EARNINGS' ? EARNINGS : fn === 'INCOME_STATEMENT' ? INCOME : fn === 'BALANCE_SHEET' ? BALANCE : {});
});

describe('B290 one request round per stock per week', () => {
    beforeAll(async () => { await startMemoryDb(); });
    afterAll(async () => { await stopMemoryDb(); vi.unstubAllGlobals(); });
    beforeEach(async () => {
        await clearMemoryDb();
        await resetFundamentalsCache();
        fetchMock.mockClear();
        vi.stubGlobal('fetch', fetchMock);
        h.key = 'TESTKEY';
    });

    it('asks EARNINGS, INCOME_STATEMENT and BALANCE_SHEET once; within the week the stored copy answers, even after a restart', async () => {
        const t0 = Date.parse('2026-12-16T00:00:00Z');
        const first = await loadFundamentals('ibm', () => t0);
        expect(first.ok).toBe(true);
        expect(fetchMock.mock.calls.map(([u]) => new URL(u as string).searchParams.get('function')).sort()).toEqual(['BALANCE_SHEET', 'EARNINGS', 'INCOME_STATEMENT']);
        // the in-memory cache gone (a restart): MongoDB still answers for six days and 23 hours
        await resetFundamentalsCache();
        const again = await loadFundamentals('IBM', () => t0 + 6 * 86_400_000 + 23 * 3600_000);
        expect(again).toEqual(first);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        // a week later: one new round
        const later = await loadFundamentals('IBM', () => t0 + 7 * 86_400_000 + 60_000);
        expect(later.ok).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(6);
        const db = await connectToDatabase();
        expect(await db.connection.collection('fundamental_series').countDocuments({ symbol: 'IBM' })).toBe(1);
    }, 30_000);

    it('two ticks at once make one round', async () => {
        const [a, b] = await Promise.all([loadFundamentals('IBM'), loadFundamentals('IBM')]);
        expect(a).toEqual(b);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    }, 30_000);

    it('the page only reads MongoDB: nothing stored → nothing asked; a fund is never asked', async () => {
        const layout: WatchLayout = { ...DEFAULT_LAYOUT, layers: [newLayer([], 'pe')] };
        expect(await readLayerFundamentals(layout, { symbol: 'IBM', isFund: false })).toBeNull();
        expect(await readLayerFundamentals({ ...layout, layers: [] }, { symbol: 'IBM', isFund: false })).toBeNull();
        expect(await loadFundamentals('QQQ')).toEqual({ ok: false, reason: 'fund' });
        expect(fetchMock).not.toHaveBeenCalled();
        await loadFundamentals('IBM');
        const stored = await readLayerFundamentals(layout, { symbol: 'IBM', isFund: false });
        expect(stored).toMatchObject({ symbol: 'IBM', due: false, result: { ok: true } });
        expect(fetchMock).toHaveBeenCalledTimes(3);
    }, 30_000);

    it('no key: nothing asked, nothing stored; a quota failure keeps the old series and waits an hour', async () => {
        h.key = '';
        expect(await loadFundamentals('IBM')).toEqual({ ok: false, reason: 'no-key' });
        expect(fetchMock).not.toHaveBeenCalled();
        h.key = 'TESTKEY';
        const t0 = Date.parse('2026-12-16T00:00:00Z');
        await loadFundamentals('IBM', () => t0);
        await resetFundamentalsCache();
        fetchMock.mockImplementationOnce(async () => json({ Information: 'our standard API rate limit is 25 requests per day.' }));
        const t1 = t0 + 8 * 86_400_000;
        const kept = await loadFundamentals('IBM', () => t1);
        expect(kept.ok).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(4);
        // within the hour: not asked again
        await resetFundamentalsCache();
        await loadFundamentals('IBM', () => t1 + 30 * 60_000);
        expect(fetchMock).toHaveBeenCalledTimes(4);
        expect((await readStoredFundamentals('IBM', t1 + 30 * 60_000))?.due).toBe(false);
        expect((await readStoredFundamentals('IBM', t1 + 61 * 60_000))?.due).toBe(true);
    }, 30_000);
});

// ---- components ----
const watch = (symbol: string, over: Partial<WatchData> = {}): WatchData => ({
    symbol, isFund: false, points: pts, withholding: 0.3, keptCount: 0, dividends: [], splits: [], events: [], earnings: [],
    source: 'tiingo', lastDate: dates.at(-1)!, fetchedAt: '2026-12-16T00:00:00Z', stale: false, ...over,
});
let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{ui}</NextIntlClientProvider>));

describe('the fundamentals group in the layers menu', () => {
    beforeEach(() => {
        Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: () => true });
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        h.getFundamentalSeries.mockClear();
    });
    afterEach(() => {
        act(() => root.unmount());
        host.remove();
        document.body.innerHTML = '';
    });

    it('ticking P/E adds one layer and asks for the stock\'s fundamentals once, from the click', async () => {
        const saved: WatchLayout[] = [];
        await render(<WatchWorkspace context="stock" data={watch('IBM')} layout={{ ...DEFAULT_LAYOUT, stockMode: 'single', layers: [] }} save={async (l) => { saved.push(l); return { ok: true }; }} />);
        expect(h.getFundamentalSeries).not.toHaveBeenCalled();
        await act(async () => { (document.querySelector('[data-layers-button]') as HTMLElement).click(); });
        expect(document.querySelector('[aria-label="基本面（个股）"]')).not.toBeNull();
        await act(async () => { (document.querySelector('[data-layer-toggle="pe"]') as HTMLElement).click(); });
        expect(h.getFundamentalSeries).toHaveBeenCalledTimes(1);
        expect(h.getFundamentalSeries).toHaveBeenCalledWith('IBM');
        expect((document.querySelector('[data-layer-toggle="pe"]') as HTMLInputElement).checked).toBe(true);
        for (const k of ['shares', 'revenue', 'dps']) expect((document.querySelector(`[data-layer-toggle="${k}"]`) as HTMLInputElement).checked).toBe(false);
    });

    it('on a fund the group is greyed out with the reason', async () => {
        await render(<WatchWorkspace context="stock" data={watch('QQQ', { isFund: true })} layout={{ ...DEFAULT_LAYOUT, stockMode: 'single', layers: [] }} save={async () => ({ ok: true })} />);
        await act(async () => { (document.querySelector('[data-layers-button]') as HTMLElement).click(); });
        const box = document.querySelector('[data-layer-toggle="pe"]') as HTMLInputElement;
        expect(box.disabled).toBe(true);
        expect(document.querySelector('[data-layer-row="pe"]')?.getAttribute('title')).toBe('只对个股（ETF 没有这些数据）');
    });

    it('opening with P/E ticked: a fresh stored copy asks nothing; none stored asks once in the background', async () => {
        const layout: WatchLayout = { ...DEFAULT_LAYOUT, stockMode: 'single', layers: [newLayer([], 'pe')] };
        await render(<WatchWorkspace context="stock" data={watch('IBM')} layout={layout} save={async () => ({ ok: true })} fundamentals={{ symbol: 'IBM', result: { ok: true, series: series() }, due: false }} />);
        expect(h.getFundamentalSeries).not.toHaveBeenCalled();
        act(() => root.unmount());
        root = createRoot(host);
        await render(<WatchWorkspace context="stock" data={watch('IBM')} layout={layout} save={async () => ({ ok: true })} />);
        expect(h.getFundamentalSeries).toHaveBeenCalledTimes(1);
    });
});
