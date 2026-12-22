// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWatchMarket, useWatchSeries } from '@/hooks/useWatchMarket';
import type { WatchData } from '@/lib/chart/store';
import { getIntraday, getWatchData } from '@/lib/background/client';

vi.mock('@/lib/background/client', () => ({ getIntraday: vi.fn(), getWatchData: vi.fn() }));

const yesterday = '2026-12-21';
const day = '2026-12-22';
const point = (date: string, price: number) => ({ date, price, open: 50, high: 53, low: 49, trPre: price, trPost: price });
const history: WatchData = { symbol: 'QQQI', isFund: true, lastDate: yesterday, points: [point(yesterday, 50)], dividends: [],
    splits: [], events: [], earnings: [], source: 'tiingo', stale: false, keptCount: 0, withholding: .3, fetchedAt: '' };

class Stream extends EventTarget {
    static opened: Stream[] = [];
    close = vi.fn();
    constructor(public url: string) {
        super();
        Stream.opened.push(this);
    }
    tick(c: number, t = Date.now() / 1000) {
        this.dispatchEvent(new MessageEvent('quotes', { data: JSON.stringify({ QQQI: { c, t } }) }));
    }
}

function Probe({ grid }: { grid?: string[] }) {
    const feed = useWatchMarket(grid ?? ['QQQI'], grid ? 'grid' : 'history');
    const { live } = useWatchSeries(grid ? [] : [history], feed);
    const symbol = grid?.[0] ?? 'QQQI';
    const d = live[0];
    return <output>{[feed.clock?.phase, feed.online, feed.current[symbol]?.price, feed.extended[symbol]?.price,
        d?.lastDate, d?.points.at(-1)?.price, d?.points.length].join('|')}</output>;
}

describe('visible watch subscription', () => {
    let host: HTMLDivElement;
    let root: Root;
    const step = (ms = 1500) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(day + 'T20:59:00Z'));
        Stream.opened = [];
        vi.stubGlobal('EventSource', Stream);
        vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
        vi.mocked(getIntraday).mockResolvedValue({ day, bars: [], plan: 'starter' });
        vi.mocked(getWatchData).mockResolvedValue(null);
        host = document.createElement('div');
        root = createRoot(host);
    });
    afterEach(() => {
        act(() => root.unmount());
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.resetAllMocks();
    });
    it('keeps one connection across a grid re-sort and drops events from a previous page', async () => {
        await act(async () => root.render(<Probe grid={['SCHD', 'QQQI']} />));
        await act(async () => root.render(<Probe grid={['QQQI', 'SCHD']} />));
        expect(Stream.opened).toHaveLength(1);
        const es = Stream.opened[0];
        await act(async () => es.tick(52));
        await step();
        expect(host.textContent).toContain('regular|true|52|');
        await act(async () => es.tick(40, Date.now() / 1000 - 60));
        await step();
        expect(host.textContent).toContain('regular|true|52|');
        await act(async () => root.render(<Probe grid={['VOO']} />));
        expect(es.close).toHaveBeenCalledOnce();
        await act(async () => es.tick(60));
        await step();
        expect(host.textContent).toBe('regular|false|||||');
        expect(getIntraday).not.toHaveBeenCalled();
    });
    it('holds the regular price through after-hours, then takes the confirmed EOD bar exactly once', async () => {
        await act(async () => root.render(<Probe />));
        const es = Stream.opened[0];
        await act(async () => es.tick(52));
        await step();
        expect(host.textContent).toBe('regular|true|52||2026-12-21|52|2');
        vi.setSystemTime(new Date(day + 'T21:01:00Z'));
        await step(10_000);
        await act(async () => es.tick(55));
        await step();
        expect(host.textContent).toBe('post|true|52|55|2026-12-21|52|2');
        expect(getWatchData).not.toHaveBeenCalled();
        vi.mocked(getWatchData).mockResolvedValue({ ...history, lastDate: day, points: [...history.points, point(day, 51)] });
        vi.setSystemTime(new Date(day + 'T21:30:00Z'));
        await step(10_000);
        expect(host.textContent).toBe('post|true|52|55|2026-12-22|51|2');
        await step(310_000);
        expect(getWatchData).toHaveBeenCalledOnce();
        expect(history.points).toHaveLength(1);
    });
});
