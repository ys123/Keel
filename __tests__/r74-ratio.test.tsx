// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';

vi.mock('next/dynamic', () => ({ default: () => () => <div data-chart-canvas /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/market', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/background/client', () => ({
    getWatchData: vi.fn(async () => null), saveWatchLayout: vi.fn(async () => ({ ok: true })), getIntraday: vi.fn(async () => null),
    getWatchDrawings: vi.fn(async () => []), saveWatchDrawing: vi.fn(), deleteWatchDrawing: vi.fn(), clearWatchDrawings: vi.fn(), saveWatchTemplate: vi.fn(), deleteWatchTemplate: vi.fn(),
}));

import WatchWorkspace from '@/components/chart/WatchWorkspace';
import { ratioSpec } from '@/lib/chart/spec';
import { DEFAULT_LAYOUT } from '@/lib/chart/watch-layout';
import { buildSeries, type SeriesBar } from '@/lib/chart/series';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import type { WatchData } from '@/lib/chart/store';

// R74 (B277): A ÷ B in compare mode

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const days: string[] = [];
for (let d = '2024-01-02'; days.length < 400; d = addDays(d, 1)) if (isTradingDay(d)) days.push(d);
const mk = (f: (i: number) => number, skip?: number): SeriesBar[] => days.filter((_, i) => i !== skip).map((date) => {
    const i = days.indexOf(date);
    return { date, open: f(i), high: f(i), low: f(i), close: f(i), divCash: i % 90 === 89 ? 0.4 : 0, splitFactor: 1 };
});
const watch = (symbol: string, bars: SeriesBar[]): WatchData => ({
    symbol, isFund: true, points: buildSeries(bars, 0.3), withholding: 0.3, keptCount: 0, dividends: [], splits: [], events: [], earnings: [],
    source: 'tiingo', lastDate: days.at(-1)!, fetchedAt: '2026-12-09T00:00:00Z', stale: false,
});
const A = watch('QQQI', mk((i) => 50 + i / 10));
const B = watch('QQQ', mk((i) => 400 + 30 * Math.sin(i / 50), 200)); // B misses a day: only common days count

let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{ui}</NextIntlClientProvider>));
beforeEach(() => {
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: () => true });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

describe('B277 ratio', () => {
    it('A ÷ B on the common days, after-tax total return, starting at 1', () => {
        const spec = ratioSpec([A, B], { range: 'all', interval: 'day', label: 'QQQI ÷ QQQ' })!;
        const line = spec.lines[0].data;
        expect(line[0].value).toBe(1);
        expect(line.some((p) => p.time === days[200])).toBe(false);
        const a = new Map(A.points.map((p) => [p.date, p.trPost]));
        const b = new Map(B.points.map((p) => [p.date, p.trPost]));
        const r0 = a.get(days[0])! / b.get(days[0])!;
        for (const d of [days[50], days[201], days.at(-1)!]) {
            const v = line.find((p) => p.time === d)!.value;
            expect(v).toBeCloseTo(a.get(d)! / b.get(d)! / r0, 10);
        }
        expect(spec.lines[0].label).toBe('QQQI ÷ QQQ');
        expect(ratioSpec([A, B, A], { range: 'all', interval: 'day', label: '' })).toBeNull();
        // weekly: the week's last common day, still from 1.00
        const wk = ratioSpec([A, B], { range: 'all', interval: 'week', label: '' })!;
        expect(wk.lines[0].data[0].value).toBe(1);
    });

    it('the switch shows the title with two symbols and is disabled with three', async () => {
        await render(<WatchWorkspace context="market" data={A} peers={[B]} layout={{ ...DEFAULT_LAYOUT, ratio: true }} save={async () => ({ ok: true })} />);
        expect((document.querySelector('[data-ratio-button]') as HTMLButtonElement).disabled).toBe(false);
        expect(document.querySelector('[data-ratio-title]')!.textContent).toContain('QQQI ÷ QQQ');
        act(() => root.unmount());
        root = createRoot(host);
        await render(<WatchWorkspace context="market" data={A} peers={[B, watch('SPY', mk((i) => 500 + i))]} layout={{ ...DEFAULT_LAYOUT, ratio: true }} save={async () => ({ ok: true })} />);
        expect((document.querySelector('[data-ratio-button]') as HTMLButtonElement).disabled).toBe(true);
        expect(document.querySelector('[data-ratio-title]')).toBeNull();
    });
});
