import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ key: 'tiingo-key-1234', plan: 'starter' as 'starter' | 'power' }));
vi.mock('@/lib/secrets/api-keys', () => ({ getTiingoCredentials: vi.fn(async () => ({ key: h.key, plan: h.plan })) }));

import {
    barsFromTiingo,
    payoutsFromTiingo,
    quoteFromTiingoIex,
    quotesFromTiingoIex,
    tiingoError,
    payoutsFromBars,
    tiingoTicker,
} from '@/lib/tiingo';
import { fetchTiingoHistory, getTiingoDividends, getTiingoQuotes, getTiingoUsage, getUnstoredDailyBars, resetTiingoState } from '@/lib/market/tiingo';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const NOW = new Date('2026-12-04T18:00:00Z');
const row = (date: string, close: number, divCash = 0) => ({
    date: `${date}T00:00:00.000Z`, open: close - 0.5, high: close + 1, low: close - 1, close, adjClose: close, divCash, splitFactor: 1,
});
const EOD = [
    row('2025-11-20', 50, 0.4), // more than a year ago: not in the TTM
    row('2026-02-20', 51, 0.4),
    row('2026-05-20', 52, 0.4),
    row('2026-08-20', 53, 0.4),
    row('2026-11-20', 54, 0.5),
    row('2026-12-03', 55),
];

describe('tiingo parsers', () => {
    it('maps our symbols to Tiingo tickers', () => {
        expect(tiingoTicker('schd')).toBe('SCHD');
        expect(tiingoTicker('BRK.B')).toBe('BRK-B');
        expect(tiingoTicker('TADAWUL:2222')).toBeNull();
        expect(tiingoTicker('BINANCE:BTCUSDT')).toBeNull();
    });

    it('reads daily bars oldest first with exchange dates', () => {
        const at = '2026-12-04T22:00:00.000Z';
        const bars = barsFromTiingo([EOD[5], EOD[4], { date: 'bad', open: 1, close: 1 }, { ...EOD[3], open: 0 }], at);
        expect(bars).toEqual([
            { date: '2026-11-20', open: 53.5, high: 55, low: 53, close: 54, adjClose: 54, divCash: 0.5, splitFactor: 1, volume: null, adjVolume: null, source: 'tiingo', fetchedAt: at },
            { date: '2026-12-03', open: 54.5, high: 56, low: 54, close: 55, adjClose: 55, divCash: 0, splitFactor: 1, volume: null, adjVolume: null, source: 'tiingo', fetchedAt: at },
        ]);
        expect(barsFromTiingo({ detail: 'Not found.' })).toBeNull();
    });

    it('fills a missing high or low from the open and close', () => {
        const [bar] = barsFromTiingo([{ date: '2026-12-03', open: 10, close: 11 }])!;
        expect([bar.high, bar.low, bar.adjClose, bar.divCash, bar.splitFactor]).toEqual([11, 10, 11, 0, 1]);
    });

    it('lists cash distributions newest first', () => {
        const payouts = payoutsFromTiingo(EOD);
        expect(payouts?.[0]).toEqual({ exDate: '2026-11-20', payDate: null, amount: 0.5 });
        expect(payouts).toHaveLength(5);
    });

    it('lists the same distributions from stored bars', () => {
        expect(payoutsFromBars(barsFromTiingo(EOD)!)).toEqual(payoutsFromTiingo(EOD));
    });

    it('turns an IEX row into the Finnhub quote shape', () => {
        const q = quoteFromTiingoIex({ ticker: 'SCHD', tngoLast: 27.5, last: null, prevClose: 27, open: 27.1, high: 27.6, low: 27, timestamp: '2026-12-04T15:00:00+00:00' });
        expect(q).toMatchObject({ c: 27.5, pc: 27, o: 27.1, h: 27.6, l: 27, t: Date.parse('2026-12-04T15:00:00Z') / 1000 });
        expect(q!.d).toBeCloseTo(0.5);
        expect(q!.dp).toBeCloseTo((0.5 / 27) * 100);
        expect(quoteFromTiingoIex({ ticker: 'X', tngoLast: null, last: null })).toBeNull();
        expect(quotesFromTiingoIex([{ ticker: 'BRK-B', tngoLast: 500, prevClose: 490 }], ['BRK.B'])).toHaveProperty('BRK.B');
    });

    it('classifies errors', () => {
        expect(tiingoError(200, [])).toBeNull();
        expect(tiingoError(401, { detail: 'Invalid token.' })).toBe('invalid');
        expect(tiingoError(429, {})).toBe('quota');
        expect(tiingoError(200, { detail: 'Error: You have run over your hourly request allocation. Your limit resets...' })).toBe('quota');
        expect(tiingoError(404, { detail: 'Error: Ticker \'ZZZZ\' not found' })).toBe('no-data');
        expect(tiingoError(502, null)).toBe('other');
    });
});

describe('tiingo requests', () => {
    beforeEach(async () => {
        h.key = 'tiingo-key-1234';
        await resetTiingoState();
        vi.stubGlobal('fetch', vi.fn());
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('sends the key in the Authorization header, never in the URL, and shares one request per symbol', async () => {
        const fetchMock = vi.mocked(fetch);
        fetchMock.mockImplementation(async () => json(EOD));
        const [bars, again] = await Promise.all([getUnstoredDailyBars('SCHD'), getUnstoredDailyBars('schd')]);
        expect(bars?.at(-1)?.close).toBe(55);
        expect(again).toEqual(bars);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        // MARKUP_HISTORY_DAYS (740) back, so an unstored stock's markup sees the whole R55 window
        expect(url).toBe('https://api.tiingo.com/tiingo/daily/SCHD/prices?startDate=2024-11-24');
        expect(url).not.toContain('tiingo-key-1234');
        expect((init.headers as Record<string, string>).Authorization).toBe('Token tiingo-key-1234');
    });

    it('does nothing without a key', async () => {
        h.key = '';
        await expect(getUnstoredDailyBars('SCHD')).resolves.toBeNull();
        await expect(fetchTiingoHistory('SCHD', '2016-12-01')).resolves.toEqual({ ok: false, error: 'invalid' });
        await expect(getTiingoQuotes(['SCHD'])).resolves.toEqual({});
        expect(fetch).not.toHaveBeenCalled();
    });

    it('asks for all missing quotes in one IEX request', async () => {
        const fetchMock = vi.mocked(fetch);
        fetchMock.mockImplementation(async () => json([
            { ticker: 'SCHD', tngoLast: 27.5, prevClose: 27 },
            { ticker: 'JEPQ', tngoLast: 58, prevClose: 57.5 },
        ]));
        const quotes = await getTiingoQuotes(['SCHD', 'JEPQ', 'TADAWUL:2222']);
        expect(Object.keys(quotes).sort()).toEqual(['JEPQ', 'SCHD']);
        expect(fetchMock.mock.calls[0][0]).toBe('https://api.tiingo.com/iex/?tickers=jepq%2Cschd');
    });

    it('keeps five years of dividends with the latest price', async () => {
        vi.mocked(fetch).mockImplementation(async () => json(EOD));
        const result = await getTiingoDividends('SCHD');
        expect(result?.price).toBe(55);
        expect(result?.payouts).toHaveLength(5);
    });

    it('remembers a failure instead of asking again', async () => {
        const fetchMock = vi.mocked(fetch);
        fetchMock.mockImplementation(async () => json({ detail: 'Invalid token.' }, 401));
        await expect(getUnstoredDailyBars('SCHD')).resolves.toBeNull();
        await expect(getUnstoredDailyBars('SCHD')).resolves.toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('fetches a history from a start date without caching it', async () => {
        const fetchMock = vi.mocked(fetch);
        fetchMock.mockImplementation(async () => json(EOD));
        const a = await fetchTiingoHistory('SCHD', '2026-11-01');
        const b = await fetchTiingoHistory('SCHD', '2026-11-01');
        expect(a.ok && a.bars.length).toBe(6);
        expect(b.ok).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[0][0]).toBe('https://api.tiingo.com/tiingo/daily/SCHD/prices?startDate=2026-11-01');
    });

    it('stops at 40 requests an hour (A4) and counts them', async () => {
        const fetchMock = vi.mocked(fetch);
        fetchMock.mockImplementation(async () => json(EOD));
        const symbols = Array.from({ length: 60 }, (_, i) => `T${i}`);
        for (const s of symbols) await getUnstoredDailyBars(s);
        expect(fetchMock).toHaveBeenCalledTimes(40);
        expect(getTiingoUsage()).toMatchObject({ hour: 40, day: 40, hourlyBudget: 40, dailyBudget: 200 });
    });

    it('lets a key marked Power past the Starter caps', async () => {
        h.plan = 'power';
        try {
            const fetchMock = vi.mocked(fetch);
            fetchMock.mockImplementation(async () => json(EOD));
            for (let i = 0; i < 60; i++) await getUnstoredDailyBars(`P${i}`);
            expect(fetchMock).toHaveBeenCalledTimes(60);
            expect(getTiingoUsage(Date.now(), 'power')).toMatchObject({ hour: 60, hourlyBudget: 8000, dailyBudget: 80000, plan: 'power' });
        } finally {
            h.plan = 'starter';
        }
    });
});
