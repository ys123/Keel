import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// R71: daily volume stored with the bars (B273), backfilled without touching anything else and resumable (B274),
// summed per week / month (B275), and still absent from the one-day IEX view (B276).
type Row = { symbol: string; date: string; [k: string]: unknown };
const h = vi.hoisted(() => ({
    rows: [] as Row[],
    status: new Map<string, Record<string, unknown>>(),
    held: [] as string[],
    fetchHistory: vi.fn(),
    plan: 'starter' as 'starter' | 'power',
}));
const sorted = (rows: Row[], dir: 1 | -1) => [...rows].sort((a, b) => (a.date < b.date ? -dir : dir));
vi.mock('@/database/mongoose', () => ({ connectToDatabase: async () => ({}) }));
vi.mock('@/database/models/ledger.model', () => ({ fillModel: () => ({ distinct: async () => h.held }) }));
vi.mock('@/database/models/watchlist.model', () => ({ watchlistModel: () => ({ find: () => ({ lean: async () => [] }) }) }));
vi.mock('@/lib/policy-store', () => ({ readPolicySymbols: async () => [] }));
vi.mock('@/database/models/provider-event.model', () => ({ providerEventModel: () => ({ create: async () => undefined }) }));
vi.mock('@/lib/secrets/api-keys', () => ({ getBackgroundTiingoCredentials: async () => ({ key: 'k', plan: h.plan }) }));
vi.mock('@/lib/market/tiingo', () => ({ fetchTiingoHistory: h.fetchHistory, getUnstoredDailyBars: vi.fn(), getUnstoredLongBars: vi.fn() }));
vi.mock('@/database/models/market-daily-bar.model', () => ({
    marketDailyBarModel: () => ({
        findOne: (f: { symbol: string }) => ({
            sort: (spec: { date: 1 | -1 }) => ({ lean: async () => sorted(h.rows.filter((r) => r.symbol === f.symbol), spec.date)[0] ?? null }),
        }),
        deleteMany: async (f: { symbol: string }) => { h.rows = h.rows.filter((r) => r.symbol !== f.symbol); },
        // $set merges into the row; a missing row is added only with upsert, as in MongoDB
        bulkWrite: async (ops: { updateOne: { filter: { symbol: string; date: string }; update: { $set: Row }; upsert?: boolean } }[]) => {
            for (const { updateOne: { filter, update, upsert } } of ops) {
                const i = h.rows.findIndex((r) => r.symbol === filter.symbol && r.date === filter.date);
                if (i >= 0) h.rows[i] = { ...h.rows[i], ...update.$set };
                else if (upsert) h.rows.push({ ...filter, ...update.$set });
            }
        },
        countDocuments: async () => 0,
    }),
}));
vi.mock('@/database/models/market-bar-status.model', () => ({
    marketBarStatusModel: () => ({
        updateOne: async (f: { symbol: string; storedSince?: null }, u: { $set: Record<string, unknown> }) => {
            if (f.storedSince === null && h.status.get(f.symbol)?.storedSince) return;
            h.status.set(f.symbol, { ...h.status.get(f.symbol), ...u.$set });
        },
        find: (f: { symbol?: { $in: string[] }; volumeFilledAt?: { $ne: null }; storedSince?: unknown }) => ({
            lean: async () => {
                if (!f.symbol) return [];
                return f.symbol.$in.filter((s) => h.status.get(s)?.volumeFilledAt).map((symbol) => ({ symbol }));
            },
        }),
    }),
}));

import { barsFromTiingo } from '@/lib/tiingo';
import { buildSeries, rebase, resample, type SeriesBar } from '@/lib/chart/series';
import { intradayFromIex } from '@/lib/chart/intraday';
import { fillVolume, resetDailyBarsState, syncStoredBars } from '@/lib/market/daily-bars';
import { runBackfill, BUDGET_WAIT_MS } from '@/lib/market/backfill-volume-loop.mjs';

const NOW = new Date('2026-12-07T23:00:00Z'); // Monday 18:00 New York: Monday's session is complete
const OLD_FETCH = '2026-01-02T22:00:00.000Z';
const tiingoRow = (date: string, close: number, volume?: number) => ({
    date: `${date}T00:00:00.000Z`, open: close, high: close + 1, low: close - 1, close, adjClose: close * 0.9, divCash: 0, splitFactor: 1,
    ...(volume === undefined ? {} : { volume, adjVolume: volume * 2 }),
});
const withVolume = (dates: string[]) => barsFromTiingo(dates.map((d, i) => tiingoRow(d, 10 + i, 1000 + i)), NOW.toISOString())!;
// A row stored before R71: no volume, fetched long ago
const oldRow = (symbol: string, date: string, close: number): Row => ({
    symbol, date, open: close, high: close + 1, low: close - 1, close, adjClose: close * 0.9, divCash: date === '2026-12-03' ? 0.5 : 0, splitFactor: 1, source: 'tiingo', fetchedAt: new Date(OLD_FETCH),
});
const DATES = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07'];

beforeEach(() => {
    resetDailyBarsState();
    h.rows = []; h.status.clear(); h.held = [];
    h.fetchHistory.mockReset();
    h.plan = 'starter';
});

describe('volume in the store (B273)', () => {
    it('reads volume and adjVolume from Tiingo rows; a row without one has null, never a made-up 0', () => {
        const bars = barsFromTiingo([tiingoRow('2026-12-04', 10, 1234.4), tiingoRow('2026-12-07', 11), { ...tiingoRow('2026-12-08', 12), volume: -5, adjVolume: 'x' }])!;
        expect(bars.map((b) => [b.volume, b.adjVolume])).toEqual([[1234, 2469], [null, null], [null, null]]);
        expect(barsFromTiingo([{ ...tiingoRow('2026-12-04', 10), volume: 0, adjVolume: 0 }])![0]).toMatchObject({ volume: 0, adjVolume: 0 });
    });

    it('a newly fetched symbol is stored with volume and marked as needing no backfill', async () => {
        h.held = ['QQQI'];
        h.fetchHistory.mockResolvedValue({ ok: true, bars: withVolume(DATES) });
        const r = await syncStoredBars(NOW);
        expect(r).toMatchObject({ added: 1, volumeFilled: 0, volumeRemaining: 0, requests: 1 });
        const rows = sorted(h.rows, 1);
        expect(rows).toHaveLength(5);
        expect(rows.map((x) => x.volume)).toEqual([1000, 1001, 1002, 1003, 1004]);
        expect(rows.map((x) => x.adjVolume)).toEqual([2000, 2002, 2004, 2006, 2008]);
        expect(h.status.get('QQQI')?.volumeFilledAt).toEqual(NOW);
        // the next run has nothing to fill and asks Tiingo nothing
        const again = await syncStoredBars(NOW);
        expect(again).toMatchObject({ volumeFilled: 0, volumeRemaining: 0, requests: 0 });
        expect(h.fetchHistory).toHaveBeenCalledTimes(1);
    });
});

describe('volume backfill (B274)', () => {
    it('sets only volume and adjVolume: close, adjClose, divCash, splitFactor and fetchedAt are unchanged, no row added', async () => {
        h.rows = DATES.map((d, i) => oldRow('SCHD', d, 20 + i));
        const before = h.rows.map((r) => ({ ...r }));
        // Tiingo now answers with a revised close, an extra later day and one day without volume: none of it may land
        const answer = withVolume([...DATES, '2026-12-08']).map((b) => ({ ...b, close: b.close + 100, adjClose: 1 }));
        answer[1] = { ...answer[1], volume: null, adjVolume: null };
        h.fetchHistory.mockResolvedValue({ ok: true, bars: answer });
        expect(await fillVolume('SCHD', { left: 5, background: true }, NOW)).toBe('filled');
        expect(h.fetchHistory).toHaveBeenCalledWith('SCHD', '2026-12-01', true); // from the oldest stored day
        expect(h.rows).toHaveLength(5);
        const after = sorted(h.rows, 1);
        for (let i = 0; i < before.length; i++) {
            const { volume, adjVolume, ...rest } = after[i];
            expect(rest).toEqual(before[i]);
            if (i === 1) expect(volume).toBeUndefined();
            else expect([volume, adjVolume]).toEqual([1000 + i, (1000 + i) * 2]);
        }
        expect(h.status.get('SCHD')?.volumeFilledAt).toEqual(NOW);
    });

    it('sync-bars fills old symbols after the bars, stops at the hourly cap and the next run continues where it stopped', async () => {
        const symbols = ['AAA', 'BBB', 'CCC', 'DDD'];
        h.held = symbols;
        h.rows = symbols.flatMap((s) => DATES.map((d, i) => oldRow(s, d, 10 + i)));
        let calls = 0;
        h.fetchHistory.mockImplementation(async () => (++calls > 2 ? { ok: false, error: 'budget' } : { ok: true, bars: withVolume(DATES) }));
        const first = await syncStoredBars(NOW);
        expect(first).toMatchObject({ behind: 0, volumeFilled: 2, volumeRemaining: 2, stoppedBy: 'budget', requests: 2 });
        expect(symbols.filter((s) => h.status.get(s)?.volumeFilledAt)).toEqual(['AAA', 'BBB']);

        // interrupted: the next run asks only for the two left
        h.fetchHistory.mockReset();
        h.fetchHistory.mockResolvedValue({ ok: true, bars: withVolume(DATES) });
        const second = await syncStoredBars(NOW);
        expect(second).toMatchObject({ volumeFilled: 2, volumeRemaining: 0, requests: 2 });
        expect(h.fetchHistory.mock.calls.map((c) => c[0])).toEqual(['CCC', 'DDD']);
        expect(h.rows.every((r) => typeof r.volume === 'number')).toBe(true);
        expect(await syncStoredBars(NOW)).toMatchObject({ volumeFilled: 0, volumeRemaining: 0, requests: 0 });
    });

    it('a 429 stops the run; a delisted symbol (no data) is marked done instead of asked every run', async () => {
        h.held = ['GONE', 'ZZZ'];
        h.rows = [...DATES.map((d) => oldRow('GONE', d, 5)), ...DATES.map((d) => oldRow('ZZZ', d, 5))];
        h.fetchHistory.mockImplementation(async (s: string) => (s === 'GONE' ? { ok: false, error: 'no-data' } : { ok: false, error: 'quota' }));
        const r = await syncStoredBars(NOW);
        expect(r).toMatchObject({ volumeFilled: 1, volumeRemaining: 1, stoppedBy: 'rateLimited' });
        expect(h.status.get('GONE')?.volumeFilledAt).toEqual(NOW);
        expect(h.status.get('ZZZ')?.volumeFilledAt).toBeUndefined();
    });

    it('the script loops until nothing waits, waits out the hourly cap, and gives up on a bad key', async () => {
        const answers = [
            { volumeFilled: 3, volumeRemaining: 4, remaining: 0, stoppedBy: 'budget' },
            { volumeFilled: 4, volumeRemaining: 0, remaining: 0 },
        ];
        const sleeps: number[] = [];
        const done = await runBackfill({ post: async () => answers.shift(), sleep: async (ms: number) => { sleeps.push(ms); } });
        expect(done).toMatchObject({ ok: true, filled: 7, remaining: 0, rounds: 2 });
        expect(sleeps).toEqual([BUDGET_WAIT_MS]);

        const bad = await runBackfill({ post: async () => ({ volumeFilled: 0, volumeRemaining: 9, stoppedBy: 'invalidKey' }), sleep: async () => undefined });
        expect(bad).toMatchObject({ ok: false, reason: 'invalidKey' });
        const stuck = await runBackfill({ post: async () => ({ volumeFilled: 0, volumeRemaining: 9, remaining: 0 }), sleep: async () => undefined });
        expect(stuck).toMatchObject({ ok: false, reason: 'no-progress', rounds: 3 });
    });

    it('the script is in the image, calls sync-bars as a manual run and the route passes that on', () => {
        const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
        expect(read('Dockerfile')).toContain('/app/scripts/backfill-volume.mjs');
        expect(read('Dockerfile')).toContain('/app/lib/market/backfill-volume-loop.mjs');
        expect(read('scripts/backfill-volume.mjs')).toContain('/api/market/sync-bars?trigger=manual');
        expect(read('app/api/market/sync-bars/route.ts')).toContain("'manual'");
    });
});

describe('volume on the chart (B275)', () => {
    const sb = (date: string, close: number, volume: number | null, splitFactor = 1): SeriesBar => ({ date, open: close, high: close, low: close, close, divCash: 0, splitFactor, volume });

    it('daily points carry volume, restated for later splits like the price', () => {
        const pts = buildSeries([sb('2026-12-01', 100, 10), sb('2026-12-02', 25, 80, 4), sb('2026-12-03', 26, null)], 0.3);
        expect(pts.map((p) => [p.price, p.volume])).toEqual([[25, 40], [25, 80], [26, undefined]]);
        expect(rebase(pts, '2026-12-02')[0].volume).toBe(80);
    });

    it('a week is the sum of its days, a month of its days; a period with no volume has none', () => {
        const pts = buildSeries([
            sb('2026-11-26', 10, 5), sb('2026-11-27', 10, 7),                                                   // week of Nov 23
            sb('2026-11-30', 10, 1), sb('2026-12-01', 11, 2), sb('2026-12-02', 12, null), sb('2026-12-04', 12, 4), // week of Nov 30
            sb('2026-12-07', 13, null),                                                                          // week of Dec 7
        ], 0);
        expect(resample(pts, 'week').map((p) => [p.date, p.volume])).toEqual([['2026-11-27', 12], ['2026-12-04', 7], ['2026-12-07', undefined]]);
        expect(resample(pts, 'month').map((p) => [p.date, p.volume])).toEqual([['2026-11-30', 13], ['2026-12-07', 6]]);
        expect(resample(pts, 'day')).toEqual(pts);
    });
});

describe('one-day view (B276)', () => {
    it('IEX five-minute bars still carry no volume, even when Tiingo sends it', () => {
        const bars = intradayFromIex([{ date: '2026-12-04T14:30:00.000Z', open: 1, high: 2, low: 1, close: 2, volume: 999 }], '2026-12-04');
        expect(bars).toHaveLength(1);
        expect(bars[0]).not.toHaveProperty('volume');
    });
});
