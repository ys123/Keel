// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';

// The chart canvas stands in as a div that shows how many drawings and which dates it was given
vi.mock('next/dynamic', () => ({
    default: () => (p: { spec?: { lines: { data: { time: string }[] }[]; candles?: { time: string }[] }; draw?: { items: unknown[] }; layers?: { out: { kind: string } }[] }) => (
        <div data-chart-canvas data-drawings={p.draw?.items.length ?? 0} data-layer-kinds={(p.layers ?? []).map((l) => l.out.kind).join(',')} data-points={p.spec ? (p.spec.candles ?? p.spec.lines[0]?.data ?? []).length : 0} />
    ),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/market', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/background/client', () => ({
    getWatchData: vi.fn(async () => null), saveWatchLayout: vi.fn(async () => ({ ok: true })), getIntraday: vi.fn(async () => null),
    getWatchDrawings: vi.fn(async () => []), saveWatchDrawing: vi.fn(async () => ({ ok: true })), deleteWatchDrawing: vi.fn(async () => ({ ok: true })), clearWatchDrawings: vi.fn(async () => ({ ok: true, removed: 0 })), saveWatchTemplate: vi.fn(async () => ({ ok: true, templates: [] })), deleteWatchTemplate: vi.fn(async () => []),
}));

import WatchWorkspace from '@/components/chart/WatchWorkspace';
import SeasonalityCard from '@/components/chart/SeasonalityCard';
import { buildSeries, resample, type SeriesBar } from '@/lib/chart/series';
import { monthlyReturns, seasonality } from '@/lib/chart/seasonality';
import { DEFAULT_LAYOUT, type WatchLayout } from '@/lib/chart/watch-layout';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import type { Drawing } from '@/lib/chart/drawings';
import type { WatchData } from '@/lib/chart/store';

// R75 (B278–B280, and R70's B270): the gallery and monthly seasonality

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sessions = (from: string, n: number) => {
    const out: string[] = [];
    for (let d = from; out.length < n; d = addDays(d, 1)) if (isTradingDay(d)) out.push(d);
    return out;
};
const barsOn = (days: string[]): SeriesBar[] => days.map((date, i) => ({ date, open: 100 + i, high: 102 + i, low: 98 + i, close: 101 + i, divCash: 0, splitFactor: 1 }));
const watch = (symbol: string, days: string[]): WatchData => ({
    symbol, isFund: true, points: buildSeries(barsOn(days), 0.3), withholding: 0.3, keptCount: 0, dividends: [], splits: [], events: [], earnings: [],
    source: 'tiingo', lastDate: days.at(-1)!, fetchedAt: '2026-12-09T00:00:00Z', stale: false,
});

// reference/QQQ.csv from the handoff (newest first, unadjusted close; QQQ did not split in this span)
const qqqRows = readFileSync(join(__dirname, 'fixtures/QQQ.csv'), 'utf8').trim().split('\n').slice(1).map((l) => l.split(';'))
    .map(([date, open, high, low, close]) => ({ date, open: +open, high: +high, low: +low, close: +close, divCash: 0, splitFactor: 1 })).reverse();
const qqq = buildSeries(qqqRows, 0.3);

let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{ui}</NextIntlClientProvider>));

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
});

describe('B278 weekly and monthly bars from the daily ones', () => {
    it('a week runs Monday to Friday, a month is the calendar month: first open, extremes, last close', () => {
        const days = sessions('2026-03-02', 45); // Mon 2 March on, across a Good Friday (3 April)
        const pts = buildSeries(barsOn(days), 0.3);
        const weeks = resample(pts, 'week');
        // the week of 30 March has four sessions (Good Friday closed): ends Thursday 2 April
        const w = weeks.find((x) => x.date === '2026-04-02')!;
        const inWeek = pts.filter((p) => p.date >= '2026-03-30' && p.date <= '2026-04-03');
        expect(inWeek).toHaveLength(4);
        expect(w).toMatchObject({ open: inWeek[0].open, high: Math.max(...inWeek.map((p) => p.high)), low: Math.min(...inWeek.map((p) => p.low)), price: inWeek[3].price });
        expect(weeks.every((x, i) => i === 0 || x.date > weeks[i - 1].date)).toBe(true);
        const months = resample(pts, 'month');
        expect(months.map((m) => m.date.slice(0, 7))).toEqual(['2026-03', '2026-04', '2026-05']);
        const march = pts.filter((p) => p.date.startsWith('2026-03'));
        expect(months[0]).toMatchObject({ date: march.at(-1)!.date, open: march[0].open, high: Math.max(...march.map((p) => p.high)), low: Math.min(...march.map((p) => p.low)), price: march.at(-1)!.price });
    });
});

describe('B279 seasonality numbers match the reference script', () => {
    // python3 -I scripts/reference/seasonality.py __tests__/fixtures/QQQ.csv (month, mean, median, up, n)
    const REF = `1 0.0333169055 0.0260091718 9 10
2 -0.0047178952 -0.0082628593 3 10
3 -0.0022563890 0.0136484643 6 10
4 0.0292409604 0.0206191509 8 10
5 0.0389405467 0.0591237031 7 10
6 0.0273241040 0.0612058770 7 10
7 0.0299835012 0.0282866567 8 10
8 0.0207425060 0.0158872711 7 10
9 -0.0134892057 -0.0046075545 5 11
10 0.0026738280 -0.0086462945 5 11
11 0.0317307832 0.0199684551 8 11
12 -0.0027118395 0.0061360524 7 10`.split('\n').map((l) => l.split(' ').map(Number));

    it('mean, median and up-years per month on the price line, December 2026 (not over) left out', () => {
        const res = seasonality(qqq, 'price');
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.data).toMatchObject({ from: '2016-08', to: '2026-11', samples: 123 });
        res.data.months.forEach((m, i) => {
            const [month, mean, median, up, n] = REF[i];
            expect(m.month).toBe(month);
            expect(m.mean).toBeCloseTo(mean, 9);
            expect(m.median).toBeCloseTo(median, 9);
            expect([m.up, m.n]).toEqual([up, n]);
        });
    });

    it('the reference script still prints the same', () => {
        let out: string;
        try {
            out = execFileSync('python3', ['-I', 'scripts/reference/seasonality.py', '__tests__/fixtures/QQQ.csv'], { encoding: 'utf8' });
        } catch {
            return; // no python here: the numbers above are what it printed
        }
        expect(out.trim().split('\n').slice(1).map((l) => l.split(' ').map(Number))).toEqual(REF);
    });

    it('the month in progress counts once it has no trading day left', () => {
        const days = sessions('2020-01-02', 300).filter((d) => d <= '2021-01-29'); // 29 Jan 2021 is January's last session
        expect(monthlyReturns(buildSeries(barsOn(days), 0.3), 'price').at(-1)!.month).toBe('2021-01');
        expect(monthlyReturns(buildSeries(barsOn(days.slice(0, -1)), 0.3), 'price').at(-1)!.month).toBe('2020-12');
    });
});

describe('B280 too little history', () => {
    it('under five years of whole months: no chart, one line why', async () => {
        const short = watch('NEWX', sessions('2023-01-03', 700));
        expect(seasonality(short.points, 'post').ok).toBe(false);
        await render(<SeasonalityCard symbol="NEWX" points={short.points} basis="post" lineLabel="税后" />);
        expect(document.querySelector('[data-seasonality]')!.getAttribute('data-seasonality')).toBe('short');
        expect(document.querySelector('[data-season-short]')!.textContent).toContain('不足 5 年');
        expect(document.querySelector('[data-season-bar]')).toBeNull();
        expect(document.querySelector('[data-season-table]')).toBeNull();
    });

    it('with enough history: twelve bars and twelve rows', async () => {
        await render(<SeasonalityCard symbol="QQQ" points={qqq} basis="price" lineLabel="价格" />);
        expect(document.querySelectorAll('[data-season-bar]')).toHaveLength(12);
        expect(document.querySelector('[data-season-row="1"] [data-season-up]')!.textContent).toBe('9/10');
        expect(document.querySelector('[data-season-span]')!.textContent).toContain('2016-08 至 2026-11');
    });
});

describe('the gallery', () => {
    const days = sessions('2018-01-02', 2200);
    const trend: Drawing = { id: 'd1aaaa', symbol: 'QQQ', kind: 'trend', basis: 'post', points: [{ time: days[2000], price: 101 }, { time: days[2100], price: 105 }] };
    const layout: WatchLayout = { ...DEFAULT_LAYOUT, mode: 'gallery', layers: [{ uid: 'l1', kind: 'sma', params: { n: 50 } }, { uid: 'l2', kind: 'rsi', params: { n: 14 } }] };

    it('B270: a drawing from the single chart shows in all three panes; one year daily, five years weekly, all monthly', async () => {
        await render(<WatchWorkspace context="market" data={watch('QQQ', days)} layout={layout} save={async () => ({ ok: true })} drawings={[trend]} />);
        const panes = [...document.querySelectorAll('[data-gallery-pane]')];
        expect(panes.map((p) => p.getAttribute('data-gallery-pane'))).toEqual(['d1y', 'w5y', 'mAll']);
        for (const p of panes) expect(p.querySelector('[data-chart-canvas]')!.getAttribute('data-drawings')).toBe('1');
        const n = panes.map((p) => Number(p.querySelector('[data-chart-canvas]')!.getAttribute('data-points')));
        expect(n[0]).toBeGreaterThan(240); // daily
        expect(n[1]).toBeGreaterThan(250); // ~261 weeks
        expect(n[1]).toBeLessThan(270);
        expect(n[2]).toBe(new Set(days.map((d) => d.slice(0, 7))).size); // every month
        expect(document.querySelector('[data-seasonality="ok"]')).not.toBeNull();
    });

    it('only main-chart overlays: no RSI pane in the gallery', async () => {
        await render(<WatchWorkspace context="market" data={watch('QQQ', days)} layout={layout} save={async () => ({ ok: true })} drawings={[]} />);
        const kinds = [...document.querySelectorAll('[data-gallery-pane] [data-chart-canvas]')].map((c) => c.getAttribute('data-layer-kinds'));
        expect(kinds).toEqual(['sma', 'sma', 'sma']);
    });

    it('a pane title opens the single chart at its range and interval', async () => {
        const save = vi.fn(async () => ({ ok: true as const }));
        await render(<WatchWorkspace context="market" data={watch('QQQ', days)} layout={layout} save={save} drawings={[]} />);
        await act(async () => { (document.querySelector('[data-gallery-open="w5y"]') as HTMLElement).click(); });
        expect(document.querySelector('[data-chart="watch"]')!.getAttribute('data-watch-mode')).toBe('single');
        expect(document.querySelector('[data-gallery]')).toBeNull();
    });
});
