// Fix round B wiring tests: B-5 behavior ticket shape, B-6 shadow executable gate in production,
// L6-08 protocol snapshot version, L3-7 unverified adjustment never occupies the formal record.
import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';

const feed = vi.hoisted(() => ({
    bars: [] as { date: string; open: number; low: number; close: number; divCash?: number; splitFactor?: number }[],
    adjustment: undefined as { day: string; split: number; dividend: number } | undefined,
}));
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'test', requireUserIdForRead: async () => 'test' }));
vi.mock('@/lib/plan-schedule', () => ({ readPlanSchedule: async () => ({ funding: [], closed: new Set() }) }));
vi.mock('@/lib/market/daily-bars', () => ({ getDailyBarsResult: async () => ({ bars: feed.bars }) }));
vi.mock('@/lib/market/reference', () => ({ orderAdjustment: async () => feed.adjustment }));
vi.mock('@/lib/chart/store', () => ({ readWithholding: async () => 0.3 }));

import { syncOffPlanFills } from '@/lib/behavior-review';
import { ensurePortfolios } from '@/lib/portfolio';
import { getShadowProgress, syncShadow } from '@/lib/shadow/store';
import { syncProtocolSnapshot } from '@/lib/review/protocol-store';
import { PROTOCOL, PROTOCOL_VERSION } from '@/lib/review/protocol';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';

const col = (name: string) => mongoose.connection.db!.collection(name);
beforeAll(startMemoryDb, 120000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T20:00:00Z'));
    feed.bars = [];
    feed.adjustment = undefined;
    await clearMemoryDb();
});
afterEach(() => vi.useRealTimers());

it('B-5: a planned buy linked through the stored ticket array is on plan, not unknown', async () => {
    await ensurePortfolios('test');
    const fillId = new mongoose.Types.ObjectId();
    await col('ledger_fills').insertOne({
        _id: fillId, userId: 'test', account: 'schwab', symbol: 'QQQI', effectiveDate: '2026-12-09',
        qty: 3, price: 50, amountCents: -15000, feesCents: 0, reinvestment: false,
    });
    await col('behavior_events').insertOne({
        userId: 'test', type: 'order_placed', ref: '2026-12-09', date: '2026-12-09', at: new Date(),
        data: { symbol: 'QQQI', account: 'schwab', ticket: [
            { limit: 5015, hundredths: 300, reserved: 15045, duration: 'Day', state: 'open', fills: [String(fillId)] },
        ] },
    });
    await syncOffPlanFills('test');
    expect(await col('behavior_events').countDocuments({ userId: 'test', type: 'unknown_fill' })).toBe(0);
    expect(await col('behavior_events').countDocuments({ userId: 'test', type: 'off_plan_fill' })).toBe(0);
});

it('L3-7: buy-date sync with an unverified adjustment writes no formal record; verified does', async () => {
    vi.setSystemTime(new Date('2026-12-09T13:00:00Z'));
    feed.bars = [
        { date: '2026-12-07', open: 100, low: 100, close: 100 },
        { date: '2026-12-08', open: 100, low: 100, close: 100 },
    ];
    feed.adjustment = undefined; // source has not answered
    await syncShadow();
    expect(await col('shadow_predictions').countDocuments({})).toBe(0);
    feed.adjustment = { day: '2026-12-09', split: 1, dividend: 0.5 };
    await syncShadow();
    const rows = await col('shadow_predictions').find({}).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].buyDate).toBe('2026-12-09');
    expect(rows[0].referenceCents).toBe(9950); // 100 - 0.50 distribution deducted
});

it('L6-08: skipping a protocol version stores the constants under their own version number', async () => {
    const v1Constants = Object.fromEntries(Object.entries(PROTOCOL).filter(([k]) => k !== 'version' && k !== 'markupWindow' && k !== 'measurement'));
    expect((await syncProtocolSnapshot('test', v1Constants, new Date('2026-12-10T12:00:00Z'))).map((v) => v.version)).toEqual([1]);
    const both = await syncProtocolSnapshot('test', PROTOCOL, new Date('2027-01-02T12:00:00Z'));
    expect(both.map((v) => v.version)).toEqual([1, PROTOCOL_VERSION]); // not [1, 2]
    // a constants change without a version bump counts on from the last snapshot
    const drift = await syncProtocolSnapshot('test', { ...PROTOCOL, idleDaysLimit: 10 }, new Date('2027-01-05T12:00:00Z'));
    expect(drift.map((v) => v.version)).toEqual([1, PROTOCOL_VERSION, PROTOCOL_VERSION + 1]);
});

it('B-6: getShadowProgress replays settled weeks as executable orders and passes them to the gate', async () => {
    // 26 weeks: Mon/Tue 100, Wed-Fri dip (alternating 98 / 97.5). Budget $300 marked each week.
    // Rule buys 2 Mon; ladder buys 1 Mon + 1 at the dip: a real executable edge with variance.
    const bars: typeof feed.bars = [];
    let d = addDays('2027-01-04', -90);
    while (d < '2027-01-04') {
        if (isTradingDay(d)) bars.push({ date: d, open: 100, low: 100, close: 100 });
        d = addDays(d, 1);
    }
    const rows = [];
    const marks = [];
    for (let w = 0; w < 26; w++) {
        const monday = addDays('2027-01-04', w * 7);
        const dip = w % 2 ? 97.5 : 98;
        const trading = [0, 1, 2, 3, 4].map((k) => addDays(monday, k)).filter((date) => isTradingDay(date));
        trading.forEach((date, k) => {
            const price = k < 2 ? 100 : dip;
            bars.push({ date, open: price, low: price, close: price });
        });
        const buyDate = trading[0];
        rows.push({
            signal: 'ladder', symbol: 'QQQI', weekStart: monday, buyDate,
            // first row is an OLD prediction without referenceCents/markup: reconstruction from bars must
            // reproduce its stored limit exactly, or the week is excluded
            ...(w === 0 ? {} : { referenceCents: 10000, markup: 0.003 }),
            predictedLimit: 10030,
            predictedLadder: [
                { leg: 1, weight: 0.5, offset: 0.003, limitCents: 10030 },
                { leg: 2, weight: 0.3, offset: -0.01, limitCents: 9900 },
                { leg: 3, weight: 0.2, offset: -0.02, limitCents: 9800 },
            ],
            ruleFillPrice: 10000, shadowFillPrice: 9900,
            createdAt: new Date(), settledAt: new Date(),
        });
        marks.push({
            userId: 'test', type: 'order_placed', ref: buyDate, date: buyDate, at: new Date(),
            data: { symbol: 'QQQI', budgetCents: 30000 },
        });
    }
    feed.bars = bars;
    await col('shadow_predictions').insertMany(rows);
    await col('behavior_events').insertMany(marks);
    vi.setSystemTime(new Date('2027-07-05T20:00:00Z'));
    const [progress] = await getShadowProgress();
    expect(progress.basis).toBe('executable');
    expect(progress.weeks).toBe(26);
    expect(progress.executableExcludedWeeks).toBe(4); // sync backfilled 4 Dec schedule weeks with no budget evidence
    expect(progress.meanEdge).toBeGreaterThan(0.001);
    expect(progress.idealMeanEdge).not.toBeNull();
    expect(progress.passed).toBe(true);
});

it('B-6: settled weeks without budget evidence are excluded and counted, never replayed on an invented budget', async () => {
    feed.bars = [];
    await col('shadow_predictions').insertMany(Array.from({ length: 26 }, (_, i) => ({
        signal: 'ladder', symbol: 'QQQI', weekStart: addDays('2026-12-07', i * 7), buyDate: addDays('2026-12-09', i * 7),
        predictedLimit: 10000, predictedLadder: [{ leg: 1, weight: 0.5, limitCents: 10000, offset: 0.005 }],
        ruleFillPrice: 10000, shadowFillPrice: 9950, createdAt: new Date(), settledAt: new Date(),
    })));
    vi.setSystemTime(new Date('2027-09-01T10:00:00Z'));
    const [progress] = await getShadowProgress();
    expect(progress.passed).toBe(false);
    expect(progress.basis).toBe('executable');
    expect(progress.weeks).toBe(0);
    expect(progress.executableExcludedWeeks).toBe(26);
    expect(progress.suggestion).toBeNull();
});
