import { describe, expect, it } from 'vitest';
import { barsSnapshot, bucketBars, combine, marketClock, projectCell, projectWatch, quoteState, tickOf, type Snapshot } from '@/lib/chart/live';
import { barOf, intradayFromIex } from '@/lib/chart/intraday';
import { compareSpec, defaultInterval, ratioSpec, WATCH_RANGES, watchSpec } from '@/lib/chart/spec';
import { watchLayers } from '@/lib/chart/layers';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import type { WatchData } from '@/lib/chart/store';

const clock = marketClock(new Date('2026-12-22T15:00:00Z'));
const { day, previous } = clock;
const points = Array.from({ length: 500 }, (_, i) => addDays(previous, i - 499)).filter(d => isTradingDay(d))
    .map(date => ({ date, price: 50, open: 49, high: 51, low: 48, trPre: 50, trPost: 50, volume: 100 }));
const base: WatchData = { symbol: 'QQQI', points, isFund: true, withholding: .3, keptCount: 0, dividends: [], splits: [],
    earnings: [], events: [], source: 'tiingo', lastDate: previous, fetchedAt: '', stale: false };
const tick: Snapshot = { day, price: 52, at: clock.ms, source: 'stream', ohl: { open: 50, high: 53, low: 49.5 } };
const labels = { trPost: 'net', trPre: 'gross', price: 'p', earnings: 'e', dividend: 'd', split: () => '', event: () => '' };

describe('watch session isolation and freshness', () => {
    it.each([
        ['2026-12-21T14:29:59Z', 'pre', '2026-12-18'],
        ['2026-12-21T14:30:00Z', 'regular', '2026-12-21'],
        ['2026-07-01T13:30:00Z', 'regular', '2026-07-01'],
        ['2026-12-24T18:00:00Z', 'post', '2026-12-24'],
        ['2026-11-27T18:00:00Z', 'post', '2026-11-27'],
        ['2026-12-25T15:00:00Z', 'closed', '2026-12-24'],
        ['2026-12-26T15:00:00Z', 'closed', '2026-12-24'],
    ])('handles %s', (value, phase, session) => {
        const now = new Date(value);
        expect(marketClock(now)).toMatchObject({ phase, day: session });
        expect(!!barOf(now, session)).toBe(phase === 'regular');
    });
    it('requires an actual fresh timestamp from the selected session, not just an open connection', () => {
        expect(tickOf({ c: 120 }, clock)).toBeNull();
        expect(tickOf({ c: 110, t: clock.ms / 1000 + 300 }, clock)).toBeNull();
        expect(tickOf({ c: NaN, t: clock.ms / 1000 }, clock)).toBeNull();
        expect(quoteState(clock, previous, undefined, true, false)).toBe('waiting');
        expect(quoteState(clock, previous, tick, true, false)).toBe('live');
        expect(quoteState(clock, previous, tick, false, true)).toBe('offline');
        expect(quoteState(clock, previous, { ...tick, source: 'snapshot' }, true, false)).toBe('delayed');
        expect(quoteState(clock, previous, { ...tick, at: tick.at - 121000 }, true, false)).toBe('stale');
        expect(quoteState(clock, day, tick, true, false)).toBe('closed');
        expect(quoteState(marketClock(new Date('2026-12-22T21:01:00Z')), previous, tick, true, false)).toBe('pending');
    });
    it('keeps the latest price and expands the day high and low once', () => {
        const later = combine(tick, { ...tick, price: 56, at: tick.at + 1000, ohl: undefined });
        expect(combine(later, tick)).toMatchObject({ price: 56, ohl: { open: 50, high: 56, low: 49.5 } });
    });
    it('resamples from 09:30 without accepting premarket, partial OHLC or stale days', () => {
        const bars = intradayFromIex([25, 30, 35, 45].map((m, i) => ({ date: day + 'T14:' + m + ':00Z',
            open: 50, high: 56, low: 47, close: 50 + i })), day);
        expect(barsSnapshot(bars, day, clock)).toMatchObject({ price: 53, at: Date.parse(day + 'T14:45:00Z'), source: 'bars' });
        expect(barsSnapshot(bars.slice(1), day, clock)?.ohl).toBeUndefined();
        expect(barsSnapshot(bars, previous, clock)).toBeUndefined();
        expect(bucketBars(bars, 15)).toHaveLength(2);
        expect(bucketBars(bars, 60)).toEqual([{ time: day + 'T09:30', open: 50, high: 56, low: 47, close: 53 }]);
    });
});

describe('non-persistent chart projection', () => {
    it.each(WATCH_RANGES)('updates the active candle in %s and retains closed bars', range => {
        const before = JSON.stringify(base);
        const projected = projectWatch(base, tick, clock);
        const chart = watchSpec(projected, { interval: defaultInterval(range), range, line: 'price', candles: true, labels });
        expect(chart.candles?.at(-1)).toMatchObject({ time: day, close: 52, high: 53 });
        expect(projected.points.at(-1)?.volume).toBeUndefined();
        expect(projected.lastDate).toBe(previous);
        expect(JSON.stringify(base)).toBe(before);
        expect(projectWatch(projected, tick, clock)).toBe(projected);
    });
    it('estimates distributions once, scales prices for splits and respects ledger withholding', () => {
        const q = { ...tick, price: 24, ohl: undefined };
        const a = { split: 2, dividend: 1, day };
        const once = projectWatch(base, q, clock, a);
        expect(once.points.at(-2)).toMatchObject({ price: 25, volume: 200 });
        expect(once.points.at(-1)?.trPre).toBe(25);
        expect(once.points.at(-1)?.trPost).toBeCloseTo(24.7);
        expect(projectWatch(base, q, clock, a)).toEqual(once);
        expect(projectWatch({ ...base, dividends: [{ date: day, amount: 1, keep: .9 }] }, q, clock, a).points.at(-1)?.trPost).toBeCloseTo(24.9);
        expect(base.points.at(-1)?.price).toBe(50);
    });
    it('rejects an unaccounted split, stale history, and out-of-session data', () => {
        expect(projectWatch(base, { ...tick, price: 25 }, clock)).toBe(base);
        expect(projectWatch(base, { ...tick, day: previous }, clock)).toBe(base);
        const stale = { ...base, points: points.slice(0, -2) };
        expect(projectWatch(stale, tick, clock)).toBe(stale);
    });
    it('uses a common date for ratios and updates the latest comparison return', () => {
        const a = projectWatch(base, tick, clock);
        const b = { ...base, symbol: 'SCHD' };
        const opts = { range: '1y', interval: 'day', label: 'ratio' } as const;
        expect(compareSpec([a, b], opts).lines[0].data.at(-1)?.value).toBeCloseTo(4);
        expect(ratioSpec([a, b], opts)?.lines[0].data.at(-1)?.time).toBe(previous);
        expect(ratioSpec([a, projectWatch(b, { ...tick, price: 50 }, clock)], opts)?.lines[0].data.at(-1)?.value).toBeCloseTo(1.04);
    });
    it('recomputes SMA, RSI and MACD and keeps volume on the last confirmed day', () => {
        const data = projectWatch(base, tick, clock);
        const results = watchLayers(['sma', 'rsi', 'macd', 'volume', 'obv'].map(kind => ({ uid: kind, kind, params: {} })),
            { ...data, basis: 'price', shown: data.points.map(p => p.date), interval: 'day', scale: 1, priceShown: true, refs: {} });
        expect(results[0].lines[0].data.at(-1)?.value).toBeGreaterThan(50);
        expect(results.map(r => r.lines[0].data.at(-1)?.time)).toEqual([day, day, day, previous, previous]);
    });
    it('changes one grid point per period without double counting or faking volume', () => {
        const cell = { symbol: 'QQQI', lastClose: 50, weight: null, ready: true, stats: null, asOf: previous,
            points: [{ t: previous, c: 50, h: 51, l: 49, o: 50, pre: 50, post: 50, v: 12 }] };
        expect(projectCell(cell, '1y', tick, clock).points.at(-1)).toMatchObject({ t: day, c: 52, v: null });
        expect(projectCell(cell, '5y', tick, clock).points).toEqual([{ t: day, c: 52, o: 50, h: 53, l: 49, v: 12, post: 52, pre: 52 }]);
        const stats = { ret: .2, retPre: .3, retPrice: .1, hi: -.2, hiPrice: 0, hiPre: 0, maxDd: 0, vol: null, volChange: null };
        const result = projectCell({ ...cell, stats }, '5y', tick, clock);
        expect(result.stats?.ret).toBeCloseTo(1.2 * 1.04 - 1);
        expect(result.stats?.retPrice).toBeCloseTo(1.1 * 1.04 - 1);
        expect(result.stats?.hi).toBeCloseTo(.8 * 1.04 - 1);
        expect(cell.points[0].c).toBe(50);
    });
});
