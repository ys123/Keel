// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import mongoose from 'mongoose';
import zh from '@/messages/zh.json';

// R73 (B281–B286): the grid. Sources from ETF_PROFILE, the period table against the chart's own numbers, sorting and
// paging, only the page's bars read, the background fill and Starter's limits.
const h = vi.hoisted(() => ({
    plan: 'power' as 'starter' | 'power',
    stored: new Set<string>(),
    cap: 6000,
    profile: null as unknown,
    ensure: vi.fn(),
    db: false,
}));
vi.mock('next/dynamic', () => ({ default: () => () => <div data-chart-canvas /> }));
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('@/lib/market/daily-bars', () => ({
    POWER_SYNC_CONCURRENCY: 3,
    // The stored set: the test's own, plus what the grid marked stored in market_bar_status (as the real one reads it)
    getStoreState: async () => {
        const marked = h.db ? ((await (await import('@/database/models/market-bar-status.model')).marketBarStatusModel({} as never).find({ storedSince: { $ne: null } }).lean()) as { symbol: string }[]).map((r) => r.symbol) : [];
        return { plan: h.plan, cap: h.cap, stored: new Map([...h.stored, ...marked].map((s) => [s, 'viewed'])), overflow: [], paused: [] };
    },
    forgetStoredSymbols: () => {},
    ensureBars: (s: string, limit: unknown) => h.ensure(s, limit),
    getStoredSymbols: async () => [...h.stored],
    getStoredLatest: async (symbols: string[]) => Object.fromEntries(symbols.map((s) => [s, null])),
}));
vi.mock('@/lib/actions/fundamentals.actions', () => ({ hasFinancialsSource: async () => true, getEtfProfile: async () => h.profile }));
vi.mock('@/lib/actions/finnhub.actions', () => ({ isUsEtp: async (s: string) => s === 'XLK' }));
vi.mock('@/lib/market/is-fund', () => ({ basketInForce: async () => ['QQQI'] }));
vi.mock('@/lib/chart/store', () => ({ readWithholding: async () => 0.3 }));

import { alphaVantageEtfProfile } from '@/lib/actions/fundamentals.helpers';
import {
    GRID_RANGES, cellPoints, gridHoldings, gridWindow, pageSize, parseSource, sortGrid, symbolStats, windowPoints, type GridRow, type StatsBar,
} from '@/lib/chart/grid';
import { buildSeries, type SeriesBar } from '@/lib/chart/series';
import { compareWindows } from '@/lib/chart/spec';
import { periodStats } from '@/lib/chart/stats';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import { marketDailyBarModel } from '@/database/models/market-daily-bar.model';
import { marketPeriodStatsModel } from '@/database/models/market-period-stats.model';
import { marketBarStatusModel } from '@/database/models/market-bar-status.model';
import { gridFilling, parseGridQuery, readGridPage, resetGridState, resolveSource, startGridFill } from '@/lib/market/grid';
import { updateSymbolStats } from '@/lib/market/period-stats';
import GridView, { SourceMenu } from '@/components/chart/GridView';
import { SHORTCUTS, shortcutFor } from '@/lib/chart/shortcuts';

const DB = !!process.env.MONGOMS_SYSTEM_BINARY || !!process.env.CI;

// ---- fixtures ------------------------------------------------------------------------------------------------------

function sessions(from: string, to: string): string[] {
    const out: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) if (isTradingDay(d)) out.push(d);
    return out;
}

/** A symbol's bars: a steady drift with a wiggle, a 2:1 split and quarterly distributions, volume doubling late. */
function barsFor(seed: number, from = '2016-01-04', to = '2026-12-15'): StatsBar[] {
    const days = sessions(from, to);
    return days.map((date, i) => {
        const pre = i < days.length / 2;
        const p = (100 + seed + i * 0.05 * (1 + (seed % 7) / 10) + Math.sin(i / 9 + seed) * 4) * (pre ? 2 : 1);
        return {
            date, open: p * 0.995, high: p * 1.01, low: p * 0.99, close: p,
            divCash: i % 63 === 30 ? 0.5 * (pre ? 2 : 1) : 0,
            splitFactor: i === Math.ceil(days.length / 2) ? 2 : 1,
            volume: 1_000_000,
        };
    });
}

const symbolsN = (n: number) => Array.from({ length: n }, (_, i) => `T${String(i).padStart(4, '0')}`);

/** An ETF_PROFILE body like Alpha Vantage's: `n` holdings with tickers, `na` without (n/a), a cash line. */
function avBody(n: number, na: number) {
    const holdings = [
        ...symbolsN(n).map((s, i) => ({ symbol: s, description: `Company ${s}`, weight: String((n - i) / 100000) })),
        ...Array.from({ length: na }, (_, i) => ({ symbol: 'n/a', description: `FERROVIAL ${i}`, weight: '0.0001' })),
        { symbol: 'n/a', description: 'US DOLLARS', weight: '0.001' },
    ];
    return { net_assets: '1000000', holdings, sectors: [] };
}

// ---- B281 ----------------------------------------------------------------------------------------------------------

describe('B281 sources from ETF_PROFILE', () => {
    const rows = (body: unknown) => {
        const p = alphaVantageEtfProfile(body)!;
        return [...p.holdings.map((x) => ({ symbol: x.symbol, weight: x.weight })), ...p.options.map((x) => ({ symbol: null, weight: x.weight })), ...p.cash.map((x) => ({ symbol: null, weight: x.weight }))];
    };
    it('QQQ: about 100 tickers, the n/a rows skipped and counted', () => {
        const g = gridHoldings(rows(avBody(101, 2)));
        expect(g.symbols).toHaveLength(101);
        expect(g.skipped).toBe(3); // two n/a holdings and the cash line
        expect(g.symbols[0].weight).toBeGreaterThan(g.symbols[1].weight);
    });
    it('IWM: 1,770 tickers', () => {
        const g = gridHoldings(rows(avBody(1770, 25)));
        expect(g.symbols).toHaveLength(1770);
        expect(g.skipped).toBe(26);
        expect(new Set(g.symbols.map((s) => s.symbol)).size).toBe(1770);
    });
    it('parses the source strings and rejects odd ones', () => {
        expect(parseSource('iwm')).toEqual({ kind: 'index', key: 'iwm', etf: 'IWM' });
        expect(parseSource('etf:xlk')).toEqual({ kind: 'etf', etf: 'XLK' });
        expect(parseSource('basket:QQQI')).toEqual({ kind: 'etf', etf: 'QQQI' });
        expect(parseSource('list:0123456789abcdef01234567')).toEqual({ kind: 'list', id: '0123456789abcdef01234567' });
        expect(parseSource('list:x')).toBeNull();
        expect(parseSource('etf:$$')).toBeNull();
        expect(parseGridQuery({ source: 'evil', size: 7, range: 'x' })).toMatchObject({ source: 'star', size: 3, range: '1y' });
    });
});

// ---- B283 ----------------------------------------------------------------------------------------------------------

describe('B283 the period table matches the daily bars', () => {
    const bars = barsFor(3);
    const stats = symbolStats(bars, [0.3, 0.1])!;
    it('1 year: same as the watch chart\'s own period table (lib/chart/stats.ts), split and distributions included', () => {
        expect(bars.some((b) => b.splitFactor === 2)).toBe(true);
        const points = buildSeries(bars as SeriesBar[], 0.3);
        const [{ window }] = compareWindows([{ symbol: 'X', points }], '1y');
        const ps = periodStats('X', window, [], 0.3)!;
        const s = stats.byW.w30['1y']!;
        expect(s.ret).toBeCloseTo(ps.totalReturn, 10);
        expect(s.maxDd).toBeCloseTo(ps.maxDrawdown?.value ?? 0, 10);
        expect(s.vol).toBeCloseTo(ps.volatility!, 10);
    });
    it('every range: return worked out by hand from the raw bars (split restated, distributions reinvested after tax)', () => {
        for (const w of [0.3, 0.1]) {
            // By hand: shares held start at 1 on the window's first close; a distribution buys more at that day's close
            for (const range of GRID_RANGES) {
                const last = bars[bars.length - 1].date;
                const { from, toDate } = gridWindow(range, last);
                let i = bars.findIndex((b) => b.date >= from);
                if (toDate) i -= 1;
                // Split factor after each bar (raw prices before the split are twice today's)
                const after = (k: number) => bars.slice(k + 1).reduce((f, b) => f * (b.splitFactor || 1), 1);
                let shares = 1;
                for (let k = i + 1; k < bars.length; k++) if (bars[k].divCash > 0) shares *= 1 + (bars[k].divCash * (1 - w)) / bars[k].close;
                const start = bars[i].close / after(i);
                const end = bars[bars.length - 1].close;
                const expected = (end * shares) / start - 1;
                expect(stats.byW[`w${w * 100}`][range]!.ret).toBeCloseTo(expected, 9);
                expect(stats.byW[`w${w * 100}`][range]!.retPrice).toBeCloseTo(end / start - 1, 9);
            }
        }
    });
    it('a split is no fall: price return over the split day is the market move only', () => {
        const k = bars.findIndex((b) => b.splitFactor === 2);
        const around = bars.slice(k - 15, k + 15);
        const s = symbolStats(around, [0.3])!;
        expect(Math.abs(s.byW.w30['1m']!.retPrice)).toBeLessThan(0.1);
    });
    it('volume change: last window against the one before', () => {
        const win = windowPoints(buildSeries(bars as SeriesBar[], 0.3), '1y');
        const first = bars.findIndex((b) => b.date === win[0].date);
        const doubled = bars.map((b, i) => ({ ...b, volume: i >= first ? 2_000_000 : 1_000_000 }));
        expect(symbolStats(doubled, [0.3])!.byW.w30['1y']!.volChange).toBeCloseTo(1, 9);
        expect(stats.byW.w30['1y']!.volChange).toBeCloseTo(0, 9);
        expect(symbolStats(bars.map((b) => ({ ...b, volume: undefined })), [0.3])!.byW.w30['1y']!.volChange).toBeNull();
    });
    it('to-date windows start from the last close before the period', () => {
        const pts = [{ date: '2026-11-27' }, { date: '2026-11-30' }, { date: '2026-12-01' }, { date: '2026-12-15' }];
        expect(windowPoints(pts, 'mtd').map((p) => p.date)).toEqual(['2026-11-30', '2026-12-01', '2026-12-15']);
    });
    it('cells: weekly over 3 years, monthly over 10, at most ~150 points', () => {
        expect(cellPoints(bars, 0.3, '1y').length).toBeGreaterThan(240);
        expect(cellPoints(bars, 0.3, '3y').length).toBeLessThanOrEqual(160);
        expect(cellPoints(bars, 0.3, '10y').length).toBeLessThanOrEqual(122);
        const c = cellPoints(bars, 0.3, '6m');
        expect(c[0].post).toBeCloseTo(c[0].c, 3); // the lines start at the first price
    });
});

// ---- B284 ----------------------------------------------------------------------------------------------------------

describe('B284 sorting and paging', () => {
    const stat = (ret: number) => ({ ret, retPre: ret, retPrice: ret, hi: 0, hiPre: 0, hiPrice: 0, maxDd: 0, vol: null, volChange: null });
    const rows: GridRow[] = symbolsN(40).map((symbol, i) => ({ symbol, weight: null, stats: i % 9 === 0 ? null : stat(((i * 37) % 11) / 100) }));
    it('ascending return, page 2 follows page 1 without a repeat or a gap; unready rows last', () => {
        const sorted = sortGrid(rows, 'ret', 'asc', 'post');
        const p1 = sorted.slice(0, pageSize(3));
        const p2 = sorted.slice(pageSize(3), 2 * pageSize(3));
        expect(new Set([...p1, ...p2].map((r) => r.symbol)).size).toBe(18);
        expect(p1[8].stats!.ret).toBeLessThanOrEqual(p2[0].stats!.ret);
        const tail = sorted.slice(-5);
        expect(tail.every((r) => r.stats === null)).toBe(true);
        expect(sorted.map((r) => r.symbol).sort()).toEqual(rows.map((r) => r.symbol).sort());
    });
    it('the arrow keys are registered shortcuts', () => {
        expect(SHORTCUTS.filter((s) => s.group === 'grid').map((s) => s.action)).toEqual(['pagePrev', 'pageNext', 'pageFirst', 'pageLast']);
        expect(shortcutFor({ key: 'ArrowRight', target: null, ctrlKey: false, metaKey: false, altKey: false })).toBe('pageNext');
    });
});

// ---- components (B284, B286) ---------------------------------------------------------------------------------------

let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{ui}</NextIntlClientProvider>));
const key = (k: string) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
const menu = (plan: 'starter' | 'power') => ({ plan, indexCounts: { qqq: 101, oef: null, spy: null, iwm: 1770 }, basket: ['QQQI'], lists: [{ id: '0123456789abcdef01234567', name: 'Banks', count: 3 }] });

describe('GridView', () => {
    beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
    afterEach(() => { act(() => root.unmount()); host.remove(); });

    it('B284: → asks for the next page, ← for the previous, End for the last', async () => {
        let release!: () => void;
        const delayed = new Promise<void>(resolve => { release = resolve; });
        const load = vi.fn(async (q: unknown) => {
            const page = (q as { page: number }).page;
            if (page === 1) await delayed;
            return {
                query: q, menu: menu('power'), total: 40, ready: 40, skipped: 0, holdingsAsOf: null, page, pages: 5, filling: false,
                cells: symbolsN(40).slice(page * 9, page * 9 + 9).map((symbol) => ({ symbol, weight: null, lastClose: 10, asOf: '2026-12-15', stats: null, ready: true, points: [] })),
            } as never;
        });
        await render(<GridView settings={{ source: 'star', sort: 'ret', dir: 'asc', size: 3, range: '1y' }} onSettings={() => {}} line="post" height={420} full={false} onOpen={() => {}} load={load} />);
        await act(async () => {});
        expect(host.querySelectorAll('[data-grid-cell]')).toHaveLength(9);
        expect(host.querySelector('[data-grid-range-shown]')!.textContent).toBe('第 1–9 个，共 40 个');
        await key('ArrowRight');
        expect(host.querySelector('[data-grid-cell]')).toBeNull();
        expect(host.querySelector('[data-grid-range-shown]')!.textContent).not.toContain('10–18');
        await act(async () => { release(); });
        expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, sort: 'ret', dir: 'asc' }));
        expect(host.querySelector('[data-grid-cell]')!.getAttribute('data-grid-cell')).toBe(symbolsN(40)[9]);
        await key('ArrowLeft');
        await act(async () => {});
        expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ page: 0 }));
        await key('End');
        await act(async () => {});
        expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ page: 4 }));
        expect(host.querySelector('[data-grid-range-shown]')!.textContent).toBe('第 37–40 个，共 40 个');
    });

    it('B286: on Starter the index and ETF rows are disabled with the reason; holdings and watchlists stay open', async () => {
        await render(<SourceMenu source="star" menu={menu('starter')} onChange={() => {}} />);
        await act(async () => { (host.querySelector('[data-source-button]') as HTMLElement).click(); });
        const btn = (s: string) => document.querySelector(`[data-source="${s}"]`) as HTMLButtonElement;
        for (const s of ['qqq', 'oef', 'spy', 'iwm', 'etf:QQQI']) expect(btn(s).disabled).toBe(true);
        for (const s of ['held', 'star', 'list:0123456789abcdef01234567']) expect(btn(s).disabled).toBe(false);
        expect(document.querySelector('[data-needs-power]')!.textContent).toContain('Tiingo Power');
        expect(btn('qqq').title).toBe('需要 Tiingo Power');
    });

    it('B286: on Power the index rows show their counts', async () => {
        await render(<SourceMenu source="iwm" menu={menu('power')} onChange={() => {}} />);
        await act(async () => { (host.querySelector('[data-source-button]') as HTMLElement).click(); });
        expect((document.querySelector('[data-source="iwm"]') as HTMLButtonElement).disabled).toBe(false);
        expect(document.querySelector('[data-source="iwm"]')!.textContent).toContain('1,770');
    });
});

// ---- server (B282, B285, B286) with a real MongoDB ------------------------------------------------------------------

describe.skipIf(!DB)('grid on the server', () => {
    beforeAll(async () => { await (await import('./helpers/memory-db')).startMemoryDb(); h.db = true; }, 120_000);
    afterAll(async () => { await (await import('./helpers/memory-db')).stopMemoryDb(); });
    beforeEach(async () => {
        await (await import('./helpers/memory-db')).clearMemoryDb();
        resetGridState();
        h.plan = 'power'; h.stored = new Set(); h.cap = 6000; h.profile = null;
        h.ensure.mockReset();
    });

    const seedBars = async (symbols: string[], from = '2025-06-02') => {
        // one write for all symbols: 30 sequential inserts of ~400 bars took most of the 5 s test budget on the CI
        // runner under coverage (B285 timed out at 5,009 ms and its leftover work failed B282 after it)
        const fetchedAt = new Date();
        await marketDailyBarModel(mongoose).insertMany(symbols.flatMap((s, i) => barsFor(i, from).map((b) => ({ ...b, symbol: s, adjClose: b.close, source: 'tiingo', fetchedAt }))), { ordered: false });
    };

    it('B286: an index source on Starter is refused with the reason', async () => {
        h.plan = 'starter';
        expect((await resolveSource('u1', parseSource('iwm')!, 'starter')).error).toBe('needsPower');
        const page = await readGridPage('u1', parseGridQuery({ source: 'etf:XLK' }));
        expect(page.error).toBe('needsPower');
        expect(page.cells).toEqual([]);
    });

    it('B285: a page reads only its own 9 symbols\' bars; paging and sorting read the period table', async () => {
        const all = symbolsN(30);
        h.stored = new Set(all);
        await seedBars(all);
        await Promise.all(all.map((s) => updateSymbolStats(s, [0.3])));
        h.profile = alphaVantageEtfProfile(avBody(30, 1));
        const spy = vi.spyOn(marketDailyBarModel(mongoose), 'find');
        const p2 = await readGridPage('u1', parseGridQuery({ source: 'qqq', sort: 'ret', dir: 'asc', page: 1 }));
        expect(p2.total).toBe(30);
        expect(p2.ready).toBe(30);
        expect(p2.skipped).toBe(2);
        expect(p2.cells).toHaveLength(9);
        expect(spy).toHaveBeenCalledTimes(1);
        const filter = spy.mock.calls[0][0] as unknown as { symbol: { $in: string[] } };
        expect(filter.symbol.$in.sort()).toEqual(p2.cells.map((c) => c.symbol).sort());
        expect(p2.cells.every((c) => c.points.length > 100)).toBe(true);
        // Page 2 continues page 1 in the stored order
        const p1 = await readGridPage('u1', parseGridQuery({ source: 'qqq', sort: 'ret', dir: 'asc', page: 0 }));
        expect(p1.cells[8].stats!.ret).toBeLessThanOrEqual(p2.cells[0].stats!.ret);
        expect(new Set([...p1.cells, ...p2.cells].map((c) => c.symbol)).size).toBe(18);
        // The ETF's holdings are kept a week: no second Alpha Vantage answer needed
        h.profile = null;
        expect((await readGridPage('u1', parseGridQuery({ source: 'qqq' }))).total).toBe(30);
        spy.mockRestore();
    }, 20_000);

    it('B282: a new source\'s symbols are stored and filled in the background; ready ones first, the count grows', async () => {
        const all = symbolsN(12);
        h.stored = new Set(all.slice(0, 4));
        await seedBars(all.slice(0, 4));
        for (const s of all.slice(0, 4)) await updateSymbolStats(s, [0.3]);
        h.profile = alphaVantageEtfProfile(avBody(12, 0));
        // The fill brings bars for a symbol in, one at a time
        let release: () => void = () => {};
        const gate = new Promise<void>((r) => { release = r; });
        h.ensure.mockImplementation(async (s: string) => {
            await gate;
            await seedBars([s]);
            return { status: 'stored' };
        });
        const first = await readGridPage('u1', parseGridQuery({ source: 'spy', sort: 'ret', dir: 'desc' }));
        expect(first.total).toBe(12);
        expect(first.ready).toBe(4);
        expect(first.filling).toBe(true);
        expect(first.cells.slice(0, 4).every((c) => c.ready)).toBe(true);
        expect(first.cells.slice(4).every((c) => !c.ready)).toBe(true);
        // The 8 new symbols were stored as "looked at from the grid"
        const status = await marketBarStatusModel(mongoose).find({ origin: 'grid' }).lean();
        expect(status.map((s) => s.symbol).sort()).toEqual(all.slice(4).sort());
        release();
        await vi.waitFor(async () => {
            expect(await marketPeriodStatsModel(mongoose).countDocuments()).toBe(12);
            expect(gridFilling()).toBe(false);
        }, { timeout: 20_000 });
        const after = await readGridPage('u1', parseGridQuery({ source: 'spy' }));
        expect(after.ready).toBe(12);
        expect(after.filling).toBe(false);
        expect(h.ensure).toHaveBeenCalledTimes(8);
    }, 60_000);

    it('review: a symbol that gets no numbers is not filled again on the next read, so the grid stops polling', async () => {
        h.stored = new Set(['NOPE']);
        // Tiingo has nothing for it: no bars, so no numbers
        h.ensure.mockResolvedValue({ status: 'failed', reason: 'notFound' });
        await startGridFill(['NOPE']);
        await vi.waitFor(() => expect(gridFilling()).toBe(false));
        expect(h.ensure).toHaveBeenCalledTimes(1);
        // The grid's next reads (every 8 s while `filling`) start nothing: filling stays false and Tiingo isn't asked
        await startGridFill(['NOPE']);
        expect(gridFilling()).toBe(false);
        expect(h.ensure).toHaveBeenCalledTimes(1);
        // An hour later it is tried again
        await startGridFill(['NOPE'], new Date(Date.now() + 3600_000 + 1));
        await vi.waitFor(() => expect(h.ensure).toHaveBeenCalledTimes(2));
    });

    it('review: a fill stopped by Tiingo\'s budget waits a few minutes before the next one', async () => {
        h.stored = new Set(['A', 'B']);
        h.ensure.mockResolvedValue({ status: 'budget' });
        await startGridFill(['A', 'B']);
        await vi.waitFor(() => expect(gridFilling()).toBe(false));
        const calls = h.ensure.mock.calls.length;
        await startGridFill(['A', 'B']);
        expect(gridFilling()).toBe(false);
        expect(h.ensure.mock.calls.length).toBe(calls);
    });

    it('Power cap: past it the new symbols are not stored and stay not ready', async () => {
        h.cap = 2;
        h.stored = new Set(['A', 'B']);
        await startGridFill(['C', 'D']);
        expect(await marketBarStatusModel(mongoose).countDocuments({ origin: 'grid' })).toBe(0);
        expect(gridFilling()).toBe(false);
    });
});
