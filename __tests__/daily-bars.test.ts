import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assessFreshness, lastCompleteSession, sessionsBetween } from '@/lib/market/freshness';

// An in-memory market_daily_bars collection with just the query shapes daily-bars.ts uses
type Row = { symbol: string; date: string; close: number; [k: string]: unknown };
const h = vi.hoisted(() => ({
    rows: [] as Row[],
    held: [] as string[],
    watched: [] as string[],
    fetchHistory: vi.fn(),
    unstored: vi.fn(),
}));
const sorted = (rows: Row[], dir: 1 | -1) => [...rows].sort((a, b) => (a.date < b.date ? -dir : dir));
const query = (rows: Row[]) => ({
    sort: (spec: { date: 1 | -1 }) => ({ lean: async () => sorted(rows, spec.date) }),
});
vi.mock('@/database/mongoose', () => ({ connectToDatabase: async () => ({}) }));
vi.mock('@/database/models/ledger.model', () => ({ fillModel: () => ({ distinct: async () => h.held }) }));
vi.mock('@/database/models/watchlist.model', () => ({ watchlistModel: () => ({ find: () => ({ lean: async () => h.watched.map((symbol, i) => ({ symbol, addedAt: new Date(i) })) }) }) }));
vi.mock('@/database/models/market-bar-status.model', () => ({ marketBarStatusModel: () => ({ find: () => ({ lean: async () => [] }), updateOne: async () => undefined }) }));
vi.mock('@/lib/policy-store', () => ({ readPolicySymbols: async () => ['QQQI'] }));
vi.mock('@/database/models/market-daily-bar.model', () => ({
    marketDailyBarModel: () => ({
        findOne: (f: { symbol: string }) => ({
            sort: (spec: { date: 1 | -1 }) => ({ lean: async () => sorted(h.rows.filter((r) => r.symbol === f.symbol), spec.date)[0] ?? null }),
        }),
        find: (f: { symbol: string; date?: { $gte: string } }) =>
            query(h.rows.filter((r) => r.symbol === f.symbol && (!f.date || r.date >= f.date.$gte))),
        deleteMany: async (f: { symbol: string }) => { h.rows = h.rows.filter((r) => r.symbol !== f.symbol); },
        bulkWrite: async (ops: { updateOne: { filter: { symbol: string; date: string }; update: { $set: Row } } }[]) => {
            for (const { updateOne: { filter, update } } of ops) {
                h.rows = h.rows.filter((r) => !(r.symbol === filter.symbol && r.date === filter.date));
                h.rows.push({ ...update.$set });
            }
        },
        countDocuments: async (f: { symbol: string }) => h.rows.filter((r) => r.symbol === f.symbol).length,
    }),
}));
vi.mock('@/lib/market/tiingo', () => ({ fetchTiingoHistory: h.fetchHistory, getUnstoredDailyBars: h.unstored }));

import { getDailyBarsResult, pickStored, resetDailyBarsState } from '@/lib/market/daily-bars';

const bar = (date: string, close: number, splitFactor = 1) => ({
    date, open: close, high: close, low: close, close, adjClose: close, divCash: 0, splitFactor, source: 'tiingo' as const, fetchedAt: '2026-12-04T22:00:00.000Z',
});

describe('freshness', () => {
    it('takes the last complete session after 16:30 New York, else the trading day before', () => {
        expect(lastCompleteSession(new Date('2026-12-04T20:00:00Z'))).toBe('2026-12-03'); // Fri 15:00 NY
        expect(lastCompleteSession(new Date('2026-12-04T21:31:00Z'))).toBe('2026-12-04'); // Fri 16:31 NY
        expect(lastCompleteSession(new Date('2026-12-06T15:00:00Z'))).toBe('2026-12-04'); // Sunday
        expect(lastCompleteSession(new Date('2026-11-27T15:00:00Z'))).toBe('2026-11-25'); // the day after Thanksgiving, before the close
    });

    it('counts trading days between two dates', () => {
        expect(sessionsBetween('2026-12-03', '2026-12-04')).toBe(1);
        expect(sessionsBetween('2026-12-04', '2026-12-07')).toBe(1); // over a weekend
        expect(sessionsBetween('2026-12-04', '2026-12-04')).toBe(0);
    });

    it('is stale only more than one session behind, or with no data', () => {
        const fri = new Date('2026-12-04T22:00:00Z');
        expect(assessFreshness('2026-12-04', fri)).toMatchObject({ behind: 0, stale: false });
        expect(assessFreshness('2026-12-03', fri)).toMatchObject({ behind: 1, stale: false });
        expect(assessFreshness('2026-12-02', fri)).toMatchObject({ behind: 2, stale: true });
        expect(assessFreshness(null, fri)).toMatchObject({ behind: null, stale: true });
    });
});

describe('stored symbols (R54)', () => {
    it('Starter: held and basket, then watchlist first come first served, without repeats, at most 30', () => {
        const pick = pickStored('starter', { held: ['qqqi', 'AAPL'], basket: ['QQQI', 'JEPQ'], watched: ['MSFT', 'BINANCE:BTCUSDT'], storedBefore: ['NVDA'] });
        expect([...pick.stored.keys()]).toEqual(['QQQI', 'AAPL', 'JEPQ', 'MSFT']);
        expect(pick.stored.get('JEPQ')).toBe('basket');
        const many = Array.from({ length: 40 }, (_, i) => `W${i}`);
        const picked = pickStored('starter', { held: ['QQQI'], basket: ['JEPQ'], watched: many, storedBefore: [] });
        expect(picked.stored.size).toBe(30);
        expect([...picked.stored.keys()].slice(0, 2)).toEqual(['QQQI', 'JEPQ']);
        expect(picked.overflow).toEqual(many.slice(28));
    });
});

describe('the bars store', () => {
    beforeEach(() => {
        resetDailyBarsState();
        h.rows = [];
        h.held = [];
        h.watched = [];
        h.fetchHistory.mockReset();
        h.unstored.mockReset();
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-04T22:00:00Z') }); // Fri 17:00 NY
    });
    afterEach(() => vi.useRealTimers());

    it('backfills ten years on first sight, then reads the store', async () => {
        h.fetchHistory.mockResolvedValue({ ok: true, bars: [bar('2026-12-03', 50), bar('2026-12-04', 51)] });
        const result = await getDailyBarsResult('QQQI');
        expect(h.fetchHistory).toHaveBeenCalledWith('QQQI', '2016-12-04', false);
        expect(result).toMatchObject({ stored: true, freshness: { lastDate: '2026-12-04', stale: false } });
        expect(result?.bars.map((b) => b.close)).toEqual([50, 51]);
        await getDailyBarsResult('QQQI');
        expect(h.fetchHistory).toHaveBeenCalledTimes(1); // current: no request
    });

    it('checks a seven-day overlap for corrected bars', async () => {
        h.rows = [{ ...bar('2026-12-02', 49), symbol: 'QQQI' }];
        h.fetchHistory.mockResolvedValue({ ok: true, bars: [bar('2026-12-03', 50), bar('2026-12-04', 51)] });
        const result = await getDailyBarsResult('QQQI', '2026-12-03');
        expect(h.fetchHistory).toHaveBeenCalledWith('QQQI', '2026-11-25', false);
        expect(result?.bars.map((b) => b.date)).toEqual(['2026-12-03', '2026-12-04']);
    });

    it('replaces a provisional close once after the correction window opens', async () => {
        h.rows = [{ ...bar('2026-12-04', 60), symbol: 'QQQI' }];
        vi.setSystemTime(new Date('2026-12-05T01:30:00Z'));
        h.fetchHistory.mockResolvedValue({ ok: true, bars: [{ ...bar('2026-12-04', 61), fetchedAt: new Date().toISOString() }] });
        await getDailyBarsResult('QQQI');
        expect((await getDailyBarsResult('QQQI'))?.bars.at(-1)?.close).toBe(61);
        expect(h.fetchHistory).toHaveBeenCalledTimes(1);
    });

    it('fetches the whole history again after a split', async () => {
        h.rows = [{ ...bar('2026-12-02', 98), symbol: 'QQQI' }];
        h.fetchHistory
            .mockResolvedValueOnce({ ok: true, bars: [bar('2026-12-03', 50, 2)] })
            .mockResolvedValueOnce({ ok: true, bars: [bar('2026-12-02', 49), bar('2026-12-03', 50, 2), bar('2026-12-04', 51)] });
        const result = await getDailyBarsResult('QQQI');
        expect(h.fetchHistory).toHaveBeenLastCalledWith('QQQI', '2016-12-04', false);
        expect(result?.bars.map((b) => b.close)).toEqual([49, 50, 51]);
    });

    it('keeps serving stale bars, marked stale, when Tiingo fails, and waits before asking again', async () => {
        h.rows = [{ ...bar('2026-12-01', 48), symbol: 'QQQI' }];
        h.fetchHistory.mockResolvedValue({ ok: false, error: 'invalid' });
        const result = await getDailyBarsResult('QQQI');
        expect(result).toMatchObject({ stored: true, freshness: { lastDate: '2026-12-01', stale: true } });
        await getDailyBarsResult('QQQI');
        expect(h.fetchHistory).toHaveBeenCalledTimes(1);
    });

    it('answers null with no data at all', async () => {
        h.fetchHistory.mockResolvedValue({ ok: false, error: 'invalid' });
        await expect(getDailyBarsResult('QQQI')).resolves.toBeNull();
    });

    it('does not store an untracked symbol', async () => {
        h.unstored.mockResolvedValue([bar('2026-12-04', 200)]);
        const result = await getDailyBarsResult('AAPL');
        expect(result).toMatchObject({ stored: false, freshness: { stale: false } });
        expect(h.fetchHistory).not.toHaveBeenCalled();
        expect(h.rows).toEqual([]);
    });

    it('stores watchlist symbols too', async () => {
        h.watched = ['AAPL'];
        h.fetchHistory.mockResolvedValue({ ok: true, bars: [bar('2026-12-04', 200)] });
        await expect(getDailyBarsResult('aapl')).resolves.toMatchObject({ stored: true });
        expect(h.unstored).not.toHaveBeenCalled();
    });

    it('never stores a bar for a session that has not finished', async () => {
        vi.setSystemTime(new Date('2026-12-04T17:00:00Z')); // Fri 12:00 NY, the session still trading
        h.rows = [{ ...bar('2026-12-02', 49), symbol: 'QQQI' }];
        h.fetchHistory.mockResolvedValue({ ok: true, bars: [bar('2026-12-03', 50), bar('2026-12-04', 50.5)] });
        const result = await getDailyBarsResult('QQQI');
        expect(result?.bars.map((b) => b.date)).toEqual(['2026-12-02', '2026-12-03']);
        expect(h.rows.map((r) => r.date).sort()).toEqual(['2026-12-02', '2026-12-03']);
    });

    it('makes no request for an untracked symbol when only stored bars are wanted', async () => {
        h.unstored.mockResolvedValue([bar('2026-12-04', 200)]);
        await expect(getDailyBarsResult('AAPL', undefined, { storedOnly: true })).resolves.toBeNull();
        expect(h.unstored).not.toHaveBeenCalled();
    });
});
