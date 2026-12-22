import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ key: 'tiingo-key-1234', plan: 'starter' as 'starter' | 'power' }));
vi.mock('@/lib/secrets/api-keys', () => ({ getTiingoCredentials: vi.fn(async () => ({ key: h.key, plan: h.plan })) }));

import { getTiingoIntraday, INTRADAY_TTL_MS, resetTiingoState, watchAdjustment } from '@/lib/market/tiingo';
import { barOf, intradayFromIex, intradaySpec, mergeLive, sessionDay, type IntradayBar } from '@/lib/chart/intraday';

// R30 (B91-B93): the one-day view: five-minute IEX bars from Tiingo, the live price folded into the last bar

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
// 2026-12-09 is a Wednesday; New York is UTC-5 in December
const NOW = new Date('2026-12-09T16:02:00Z'); // 11:02 New York
const rows = [
    { date: '2026-12-09T14:25:00.000Z', open: 1, high: 1, low: 1, close: 1 },         // 09:25 pre-market: dropped
    { date: '2026-12-09T14:30:00.000Z', open: 50, high: 50.4, low: 49.9, close: 50.2 }, // 09:30
    { date: '2026-12-09T14:35:00.000Z', open: 50.2, high: 50.3, low: 50.0, close: 50.1 },
    { date: '2026-12-09T21:00:00.000Z', open: 2, high: 2, low: 2, close: 2 },          // 16:00: after hours, dropped
];

describe('IEX five-minute bars (B91)', () => {
    beforeEach(async () => {
        await resetTiingoState();
        vi.stubGlobal('fetch', vi.fn(async () => json(rows)));
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    for (const plan of ['power', 'starter'] as const) {
        it(`${plan}: asks /iex/{ticker}/prices for today's 5-minute bars, regular hours only`, async () => {
            h.plan = plan;
            const got = await getTiingoIntraday('QQQI', '2026-12-09');
            const url = new URL(vi.mocked(fetch).mock.calls[0][0] as string);
            expect(url.pathname).toBe('/iex/qqqi/prices');
            expect(url.searchParams.get('resampleFreq')).toBe('5min');
            expect(url.searchParams.get('startDate')).toBe('2026-12-09');
            expect(url.searchParams.get('columns')).toBe('open,high,low,close');
            expect(url.toString()).not.toContain(h.key);
            expect(got?.plan).toBe(plan);
            expect(got?.bars.map((b) => b.time)).toEqual(['2026-12-09T09:30', '2026-12-09T09:35']);
        });
    }

    it('Power caches 60 seconds, Starter 15 minutes', async () => {
        expect(INTRADAY_TTL_MS).toEqual({ power: 60_000, starter: 900_000 });
        h.plan = 'power';
        await getTiingoIntraday('QQQ', '2026-12-09');
        await getTiingoIntraday('QQQ', '2026-12-09');
        expect(fetch).toHaveBeenCalledTimes(1);
        vi.setSystemTime(new Date(NOW.getTime() + 61_000));
        await getTiingoIntraday('QQQ', '2026-12-09');
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('switching Starter to Power takes effect at once, not after the 15-minute entry', async () => {
        h.plan = 'starter';
        await getTiingoIntraday('SPY', '2026-12-09');
        h.plan = 'power';
        const got = await getTiingoIntraday('SPY', '2026-12-09');
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(got?.plan).toBe('power');
    });

    it('only keeps matching action fields and shares the hourly read', async () => {
        const day = '2026-12-09';
        vi.mocked(fetch).mockResolvedValueOnce(json([
            { date: '2026-12-08', divCash: 1, splitFactor: 1 },
            { date: day + 'T00:00:00Z', divCash: 0.15, splitFactor: 2, close: 55, volume: 100 },
        ]));
        expect(await watchAdjustment('QQQI', day)).toEqual({ day, dividend: 0.15, split: 2 });
        await watchAdjustment('QQQI', day);
        expect(fetch).toHaveBeenCalledTimes(1);
        vi.mocked(fetch).mockResolvedValueOnce(json([{ date: day, divCash: 1, splitFactor: 0 }]));
        expect(await watchAdjustment('SCHD', day)).toBeUndefined();
    });

    it('the session shown: today once open, else the last trading day', () => {
        expect(sessionDay(NOW)).toBe('2026-12-09');
        expect(sessionDay(new Date('2026-12-09T13:00:00Z'))).toBe('2026-12-08'); // 08:00 New York
        expect(sessionDay(new Date('2026-12-12T16:00:00Z'))).toBe('2026-12-11'); // Saturday
    });
});

describe('IEX note and no volume (B92)', () => {
    it('the one-day view carries the fixed IEX line, and no chart code draws volume', () => {
        const zh = JSON.parse(readFileSync('messages/zh.json', 'utf8'));
        expect(zh.Chart.intraday.iexNote).toBe('盘中数据来自 IEX 一家交易所：价格接近全市场，成交量只占很小一部分，所以不显示成交量。');
        const src = readFileSync('components/chart/IntradayChart.tsx', 'utf8');
        expect(src).toContain("t('intraday.iexNote')");
        // R69/R71: daily charts may draw a volume pane (PriceChart's layers); the one-day view never gets layers
        for (const f of ['components/chart/IntradayChart.tsx', 'lib/chart/intraday.ts']) {
            expect(readFileSync(f, 'utf8'), f).not.toMatch(/HistogramSeries|\.volume\b|volume:|layers/);
        }
        expect(readFileSync('components/chart/WatchWorkspace.tsx', 'utf8')).toContain('if (intraday || !layers.length) return [];');
    });
    it('the chart has the price and yesterday\'s close only: no volume, no candles', () => {
        const bars = intradayFromIex(rows, '2026-12-09');
        const spec = intradaySpec(bars, 50.0, { price: 'p', prevClose: 'pc' });
        expect(spec.lines.map((l) => l.kind)).toEqual(['price']);
        expect(spec.candles).toBeNull();
        expect(spec.priceLines).toEqual([{ kind: 'prevClose', price: 50, label: 'pc' }]);
        expect(JSON.stringify(spec)).not.toMatch(/volume/i);
    });
});

describe('live price into the last bar (B93)', () => {
    const day = '2026-12-09';
    const bars: IntradayBar[] = [
        { time: '2026-12-09T10:55', open: 50, high: 50.5, low: 49.8, close: 50.1 },
        { time: '2026-12-09T11:00', open: 50.1, high: 50.2, low: 50.0, close: 50.15 },
    ];
    it('moves close, high and low of the last bar without adding bars', () => {
        let b: readonly IntradayBar[] = bars;
        b = mergeLive(b, 50.4, new Date('2026-12-09T16:01:10Z'), day);
        b = mergeLive(b, 49.9, new Date('2026-12-09T16:02:30Z'), day);
        b = mergeLive(b, 50.05, new Date('2026-12-09T16:04:59Z'), day);
        expect(b).toHaveLength(2);
        expect(b[1]).toEqual({ time: '2026-12-09T11:00', open: 50.1, high: 50.4, low: 49.9, close: 50.05 });
        expect(b[0]).toBe(bars[0]);
    });
    it('a tick in the next five minutes opens one bar; old ticks and ones outside hours change nothing', () => {
        const next = mergeLive(bars, 50.3, new Date('2026-12-09T16:05:00Z'), day);
        expect(next.map((x) => x.time)).toEqual(['2026-12-09T10:55', '2026-12-09T11:00', '2026-12-09T11:05']);
        expect(mergeLive(bars, 50.3, new Date('2026-12-09T15:50:00Z'), day)).toBe(bars);    // 10:50: older
        expect(mergeLive(bars, 50.3, new Date('2026-12-09T21:30:00Z'), day)).toBe(bars);    // after hours
        expect(mergeLive(bars, 50.3, new Date('2026-12-10T16:00:00Z'), day)).toBe(bars);    // another day
        expect(mergeLive(bars, 0, new Date('2026-12-09T16:01:00Z'), day)).toBe(bars);
        expect(barOf(new Date('2026-12-09T14:30:00Z'), day)).toBe('2026-12-09T09:30');
        expect(barOf(new Date('2026-12-09T20:59:59Z'), day)).toBe('2026-12-09T15:55');
    });
});
