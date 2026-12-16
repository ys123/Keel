// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';

vi.mock('next/dynamic', () => ({ default: () => () => <div data-chart-canvas /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/market', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/background/client', () => ({
    getWatchData: vi.fn(async () => null), saveWatchLayout: vi.fn(async () => ({ ok: true })), getIntraday: vi.fn(async () => null),
    getWatchDrawings: vi.fn(async () => []), saveWatchDrawing: vi.fn(async () => ({ ok: true })), deleteWatchDrawing: vi.fn(async () => ({ ok: true })), clearWatchDrawings: vi.fn(async () => ({ ok: true, removed: 0 })), saveWatchTemplate: vi.fn(async () => ({ ok: true, templates: [] })), deleteWatchTemplate: vi.fn(async () => []),
}));
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'u1', requireUserIdForRead: async () => 'u1' }));

import WatchWorkspace from '@/components/chart/WatchWorkspace';
import DrawToolbar from '@/components/chart/DrawToolbar';
import { useDrawings } from '@/hooks/useDrawings';
import {
    MAX_DRAWINGS, dateToLogical, drawingsOn, hitTest, logicalToDate, parseDrawing, shifted, snapPrice, type Drawing,
} from '@/lib/chart/drawings';
import { DEFAULT_LAYOUT, type WatchLayout } from '@/lib/chart/watch-layout';
import { buildSeries, type SeriesBar } from '@/lib/chart/series';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import type { WatchData } from '@/lib/chart/store';
import { clearDrawings, readDrawings, removeDrawing, writeDrawing } from '@/lib/chart/drawings-store';
import { getBehaviorReview } from '@/lib/behavior-review';
import { connectToDatabase } from '@/database/mongoose';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { SHORTCUTS, shortcutFor } from '@/lib/chart/shortcuts';

// R70 (B267–B272): drawing on the watch chart

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const days: string[] = [];
for (let d = '2024-01-02'; days.length < 300; d = addDays(d, 1)) if (isTradingDay(d)) days.push(d);
const bars: SeriesBar[] = days.map((date, i) => ({ date, open: 100, high: 101, low: 99, close: 100 + i / 10, divCash: 0, splitFactor: 1 }));
const watch = (symbol: string): WatchData => ({
    symbol, isFund: true, points: buildSeries(bars, 0.3), withholding: 0.3, keptCount: 0, dividends: [], splits: [], events: [], earnings: [],
    source: 'tiingo', lastDate: days.at(-1)!, fetchedAt: '2026-12-09T00:00:00Z', stale: false,
});
const trend = (id: string, basis: Drawing['basis'] = 'price', symbol = 'QQQ'): Drawing => ({ id, symbol, kind: 'trend', basis, points: [{ time: days[10], price: 101 }, { time: days[50], price: 105 }] });
const note = (id: string, text: string, symbol = 'QQQ'): Drawing => ({ id, symbol, kind: 'text', basis: 'post', points: [{ time: days[20], price: 102 }], text });

let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{ui}</NextIntlClientProvider>));
const click = (el: Element | null) => act(() => { (el as HTMLElement).click(); });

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

describe('the drawing itself', () => {
    it('the server keeps only a well-formed drawing', () => {
        expect(parseDrawing(trend('dabc123'))).toEqual(trend('dabc123'));
        expect(parseDrawing({ ...trend('dabc123'), points: [{ time: days[0], price: 1 }] })).toBeNull(); // a trend line takes two points
        expect(parseDrawing({ ...trend('dabc123'), kind: 'arrow' })).toBeNull();
        expect(parseDrawing({ ...trend('dabc123'), basis: 'x' })).toBeNull();
        expect(parseDrawing({ ...trend('dabc123'), symbol: 'bad symbol' })).toBeNull();
        expect(parseDrawing({ ...note('dabc124', ''), text: '   ' })).toBeNull();
        expect(parseDrawing(note('dabc124', 'x'.repeat(500)))!.text).toHaveLength(200);
        expect(parseDrawing({ ...trend('dabc123'), points: [{ time: 'yesterday', price: 1 }, { time: days[1], price: 2 }] })).toBeNull();
    });

    it('dates map to the chart index (a weekly chart: the week\'s last session) and back', () => {
        const weeks = days.filter((_, i) => i % 5 === 4);
        expect(dateToLogical(weeks, days[0])).toBe(0);
        expect(dateToLogical(weeks, weeks[3])).toBe(3);
        expect(logicalToDate(weeks, 2.6)).toBe(weeks[3]);
        expect(logicalToDate(weeks, -5)).toBe(weeks[0]);
        expect(logicalToDate(weeks, 999)).toBe(weeks.at(-1));
    });

    it('the magnet pulls to the nearest of high, low, close within 12 px', () => {
        const toY = (v: number) => 1000 - v * 10;
        expect(snapPrice(100.3, toY(100.3), [101, 99, 100], toY)).toBe(100);
        expect(snapPrice(105, toY(105), [101, 99, 100], toY)).toBe(105);
    });
});

describe('B268 editing', () => {
    it('a drag on an end point picks the point; on the line, the whole line; Delete and drag shortcuts are listed', () => {
        const d = trend('dabc123');
        const xy = [{ x: 10, y: 100 }, { x: 110, y: 0 }];
        expect(hitTest(d, xy, { x: 11, y: 99 })).toEqual({ part: 'point', index: 0 });
        expect(hitTest(d, xy, { x: 60, y: 50 })).toEqual({ part: 'body' });
        expect(hitTest(d, xy, { x: 60, y: 90 })).toBeNull();
        expect(hitTest({ ...d, kind: 'hline', points: [d.points[0]] }, [{ x: 10, y: 100 }], { x: 500, y: 103 })).toEqual({ part: 'body' });
        const moved = shifted(d, days, 5, 2);
        expect(moved.points).toEqual([{ time: days[15], price: 103 }, { time: days[55], price: 107 }]);
        expect(shortcutFor({ key: 'Delete', target: document.body, ctrlKey: false, metaKey: false, altKey: false })).toBe('delete');
        expect(SHORTCUTS.find((s) => s.action === 'delete')!.group).toBe('drawing');
    });

    it('a moved end point is saved with its new coordinates; Delete removes it', async () => {
        const save = vi.fn(async () => ({ ok: true as const }));
        const del = vi.fn(async () => ({ ok: true }));
        let api!: ReturnType<typeof useDrawings>;
        function Probe() { api = useDrawings('QQQ', [trend('dabc123')], { get: vi.fn(async () => []), save, del, clear: vi.fn(async () => ({ ok: true, removed: 0 })) }); return <p data-n={api.items.length} />; }
        await render(<Probe />);
        const moved = { ...trend('dabc123'), points: [{ time: days[12], price: 103 }, trend('dabc123').points[1]] };
        await act(async () => { api.update(moved); });
        expect(save).toHaveBeenCalledWith(moved);
        expect(api.items[0].points[0]).toEqual({ time: days[12], price: 103 });
        await act(async () => { api.remove('dabc123'); });
        expect(del).toHaveBeenCalledWith('dabc123');
        expect(api.items).toEqual([]);
    });

    it('"clear all" asks again before it clears', async () => {
        const onClear = vi.fn();
        await render(<DrawToolbar tool="select" onTool={() => {}} magnet onMagnet={() => {}} symbol="QQQ" count={3} onClear={onClear} />);
        await click(document.querySelector('[data-draw-clear]'));
        expect(onClear).not.toHaveBeenCalled();
        expect(document.querySelector('[data-clear-confirm]')!.textContent).toContain('清除 QQQ 的全部 3 条？');
        await click(document.querySelector('[data-clear-confirm] button:not([data-clear-yes])'));
        expect(document.querySelector('[data-clear-confirm]')).toBeNull();
        expect(onClear).not.toHaveBeenCalled();
        await click(document.querySelector('[data-draw-clear]'));
        await click(document.querySelector('[data-clear-yes]'));
        expect(onClear).toHaveBeenCalledTimes(1);
    });

    it('a write the server refuses (the 200 cap) is undone with a note', async () => {
        let api!: ReturnType<typeof useDrawings>;
        const save = vi.fn(async () => ({ ok: false as const, reason: 'full' as const }));
        function Probe() { api = useDrawings('QQQ', [], { get: vi.fn(async () => []), save, del: vi.fn(), clear: vi.fn() } as never); return null; }
        await render(<Probe />);
        await act(async () => { api.create(trend('dabc999')); });
        expect(api.items).toEqual([]);
        expect(api.note).toBe('full');
    });
});

describe('B269 drawings stay on their line', () => {
    it('a line drawn on the price is not shown on the after-tax line, and a note says so', async () => {
        expect(drawingsOn([trend('d1aaaa'), trend('d2aaaa', 'post')], 'post')).toEqual({ shown: [trend('d2aaaa', 'post')], hidden: { price: 1 } });
        const layout: WatchLayout = { ...DEFAULT_LAYOUT, mode: 'single', line: 'post' };
        await render(<WatchWorkspace context="stock" data={watch('QQQ')} layout={layout} save={async () => ({ ok: true })} drawings={[trend('d1aaaa')]} />);
        expect(document.querySelector('[data-draw-note]')!.textContent).toBe('另有 1 条线画在价格下，切过去才显示');
        expect(document.querySelectorAll('[data-draw-toolbar] [data-tool]')).toHaveLength(9); // 8 drawing tools and R79's measure
    });

    it('on the price line the note is gone', async () => {
        const layout: WatchLayout = { ...DEFAULT_LAYOUT, mode: 'single', line: 'price' };
        await render(<WatchWorkspace context="stock" data={watch('QQQ')} layout={layout} save={async () => ({ ok: true })} drawings={[trend('d1aaaa')]} />);
        expect(document.querySelector('[data-draw-note]')).toBeNull();
    });

    it('compare mode has no drawing tools', async () => {
        await render(<WatchWorkspace context="market" data={watch('QQQ')} peers={[watch('SPY')]} layout={DEFAULT_LAYOUT} save={async () => ({ ok: true })} drawings={[trend('d1aaaa')]} />);
        expect(document.querySelector('[data-draw-toolbar]')).toBeNull();
    });
});

describe('B271, B272 storage', () => {
    beforeAll(async () => { await startMemoryDb(); });
    afterAll(async () => { await stopMemoryDb(); });

    it('a text note is a watch_note on the review page; editing changes it; deleting removes it', async () => {
        await clearMemoryDb();
        expect(await writeDrawing('u1', note('dnote01', '放量突破前高'))).toEqual({ ok: true });
        let review = await getBehaviorReview();
        expect(review.notes).toEqual([expect.objectContaining({ id: 'dnote01', symbol: 'QQQ', time: days[20], text: '放量突破前高' })]);
        await writeDrawing('u1', note('dnote01', '改过的备注'));
        review = await getBehaviorReview();
        expect(review.notes.map((n) => n.text)).toEqual(['改过的备注']);
        // trend lines do not go to behavior_events
        await writeDrawing('u1', trend('dtrend1'));
        const db = await connectToDatabase();
        expect(await db.connection.collection('behavior_events').countDocuments({ type: 'watch_note' })).toBe(1);
        await removeDrawing('u1', 'dnote01');
        review = await getBehaviorReview();
        expect(review.notes).toEqual([]);
        await writeDrawing('u1', note('dnote02', 'x'));
        expect(await clearDrawings('u1', 'QQQ')).toBe(2);
        expect(await db.connection.collection('behavior_events').countDocuments({ type: 'watch_note' })).toBe(0);
    });

    it('the 201st drawing on a symbol is refused; another user sees and changes nothing of it', async () => {
        await clearMemoryDb();
        const db = await connectToDatabase();
        await db.connection.collection('watch_drawings').insertMany(Array.from({ length: MAX_DRAWINGS }, (_, i) => ({
            userId: 'u1', drawingId: `dfill${String(i).padStart(3, '0')}`, symbol: 'QQQ', kind: 'hline', basis: 'post', points: [{ time: days[0], price: 100 + i }], createdAt: new Date(), updatedAt: new Date(),
        })));
        expect(await writeDrawing('u1', trend('dover201'))).toEqual({ ok: false, reason: 'full' });
        // changing one of the 200 still works, and another symbol has its own 200
        expect(await writeDrawing('u1', { ...trend('dfill000'), kind: 'hline', points: [{ time: days[1], price: 99 }] })).toEqual({ ok: true });
        expect(await writeDrawing('u1', trend('dspy001', 'post', 'SPY'))).toEqual({ ok: true });
        expect(await readDrawings('u1', 'QQQ')).toHaveLength(MAX_DRAWINGS);
        // u2: reads nothing, deletes nothing of u1's, and its write with the same id is its own
        expect(await readDrawings('u2', 'QQQ')).toEqual([]);
        expect(await removeDrawing('u2', 'dfill001')).toBe(false);
        expect(await clearDrawings('u2', 'QQQ')).toBe(0);
        expect(await writeDrawing('u2', trend('dfill002'))).toEqual({ ok: true });
        expect((await readDrawings('u1', 'QQQ')).find((d) => d.id === 'dfill002')!.kind).toBe('hline');
        // a drawing can't be moved to another symbol by its id
        expect(await writeDrawing('u1', { ...trend('dfill003'), symbol: 'SPY' })).toEqual({ ok: false, reason: 'invalid' });
    });
});
