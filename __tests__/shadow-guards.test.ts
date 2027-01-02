import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { getShadowProgress, syncShadow } from '@/lib/shadow/store';
import { edgeOf, predictWeek, settleWeek } from '@/lib/shadow/simulate';
import { evaluateGate } from '@/lib/shadow/gates';
import { isTradingDay, addDays } from '@/lib/nyse-calendar';
import { barsFromTiingo } from '@/lib/tiingo';
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('@/lib/better-auth/auth', () => ({ requireUserIdForRead: async () => 'test' }));
vi.mock('@/lib/plan-schedule', () => ({ readPlanSchedule: async () => ({ funding: [], closed: new Set() }) }));
const feed = vi.hoisted(() => ({ bars: [] as { date: string; open: number; low: number; close: number }[] }));
vi.mock('@/lib/market/daily-bars', () => ({ getDailyBarsResult: async () => ({ bars: feed.bars }) }));
// L3-7: the buy-date adjustment is verified (no corporate action) unless a test says otherwise
vi.mock('@/lib/market/reference', () => ({ orderAdjustment: async () => ({ day: '2026-12-09', split: 1, dividend: 0 }) }));
const date = (d: string) => vi.setSystemTime(new Date(d));
const rows = () => mongoose.connection.db!.collection('shadow_predictions').find({}, { projection: { _id: 0, buyDate: 1, predictedLimit: 1, ruleFillPrice: 1, shadowFillPrice: 1 } }).sort({ buyDate: 1 }).toArray();
const bar = (d: number, open: number, low = open, close = open) => ({ date: '2026-12-' + String(d).padStart(2, '0'), open, low, close });
beforeAll(startMemoryDb, 120000);
afterAll(stopMemoryDb);
beforeEach(async () => { vi.useFakeTimers({ toFake: ['Date'] }); date('2026-12-26T12:00:00Z'); feed.bars = []; await clearMemoryDb(); });
afterEach(() => { vi.useRealTimers(); });

it('a missing buy-date or intermediate session leaves a week pending', () => {
    const days = [bar(18, 100), bar(21, 100), bar(22, 90), bar(23, 100), bar(24, 100)];
    const full = settleWeek(days, '2026-12-21'), missingFirst = settleWeek(days.filter((_, i) => i !== 1), '2026-12-21'), missingSecond = settleWeek(days.filter((_, i) => i !== 2), '2026-12-21');
    expect(full).not.toBeNull();
    expect([missingFirst, missingSecond]).toEqual([null, null]);
});

it('repriced historical bars cannot replace an already stored buy-date limit', async () => {
    date('2026-12-09T13:00:00Z');
    feed.bars = [bar(8, 100)];
    await syncShadow();
    const first = (await rows())[0];
    date('2026-12-11T23:00:00Z');
    feed.bars = [bar(8, 110), bar(9, 106, 105), bar(10, 90), bar(11, 90)];
    await syncShadow();
    const second = (await rows())[0];
    expect(first.predictedLimit).toBe(10050);
    expect(second.ruleFillPrice).toBe(9000);
});

it('C-10: a preview before the buy date writes no formal record; the buy date itself does', async () => {
    date('2026-12-08T23:00:00Z'); // the evening before the Dec 9 buy date
    feed.bars = [bar(7, 100), bar(8, 100)];
    await syncShadow();
    expect(await rows()).toEqual([]);
    date('2026-12-09T13:00:00Z');
    await syncShadow();
    const written = await rows();
    expect(written).toHaveLength(1);
    expect(written[0].buyDate).toBe('2026-12-09');
});

it('compare raw low before converting an execution to cents', () => {
    const bars = [bar(18, 100), bar(21, 101, 100.501), bar(22, 95), bar(23, 95), bar(24, 95)];
    const f = settleWeek(bars, '2026-12-21');
    expect(f?.ruleFill).toBe(9500);
});

it('zero variance does not create a significant t statistic', () => {
    const cases = [.001, .002, .003, .005, .01].map(mean => ({ mean, ...evaluateGate(Array(26).fill(mean), 1) }));
    expect(cases.every(c => c.t === null && !c.passed)).toBe(true);
});

it('25 and 26 week boundaries and the edge and variance conditions', () => {
    const results = [25, 26, 52].flatMap(n => [.0008, .0012].flatMap(m => [.0003, .02].map(s => {
        const a = Array.from({ length: n }, (_, j) => m + (j % 2 ? s : -s)), g = evaluateGate(a, 1, a); // executable edges (C-09)
        return g.passed === (n >= 26 && m > .001 && s < .01);
    })));
    expect(results.every(Boolean)).toBe(true);
});

it('holiday placeholder cannot enter the prediction history as a tradable date', () => {
    const bars = barsFromTiingo([{ ...bar(24, 100), high: 101, volume: 10 }, { ...bar(25, 100), high: 100, volume: 0 }])!;
    const bad = bars.filter(b => !isTradingDay(b.date)).map(b => b.date);
    expect(bad).toEqual([]);
});

it('a stale settled week is not an actionable suggestion when the provider is offline', async () => {
    const samples = Array.from({ length: 26 }, (_, i) => ({ signal: 'ladder', symbol: 'QQQI', weekStart: addDays('2026-12-07', i * 7), buyDate: addDays('2026-12-09', i * 7), predictedLimit: 10000, predictedLadder: [{ leg: 1, weight: .5, limitCents: 10000, offset: .005 }], ruleFillPrice: 10000, shadowFillPrice: i % 2 ? 9950 : 9960, settledAt: new Date('2027-06-12T23:00:00Z') }));
    await mongoose.connection.db!.collection('shadow_predictions').insertMany(samples);
    date('2027-09-01T10:00:00Z');
    feed.bars = [];
    const g = await getShadowProgress();
    // C-09/B-6: stored ideal-model weeks alone can no longer pass the gate, stale or not; with no bars
    // or budget evidence they are excluded from the executable gate and counted
    expect(g[0].passed).toBe(false);
    expect(g[0].basis).toBe('executable');
    expect(g[0].weeks).toBe(0);
    expect(g[0].executableExcludedWeeks).toBe(26);
    expect(g[0].suggestion).toBeNull();
});

it('mixed split basis must not materially change the simulated shadow signal', () => {
    const sample = [bar(18, 90), bar(21, 90), bar(22, 90), bar(23, 90), { ...bar(24, 30), splitFactor: 3 }];
    const singleBasis = sample.map(b => ({ ...b, open: 30, low: 30, close: 30, splitFactor: 1 }));
    const raw = settleWeek(sample, '2026-12-21')!;
    expect(raw).toEqual({ ruleFill: 9000, shadowFill: 9000 });
    expect(edgeOf(raw)).toBe(edgeOf(settleWeek(singleBasis, '2026-12-21')!));
});

it('honors extra closures and stops a retry at the first gap', () => {
    const bars = [bar(18, 100), bar(21, 100), bar(23, 100), bar(24, 110), bar(29, 90)];
    const closed = new Set(['2026-12-22']);
    expect(predictWeek([bar(21, 100)], '2026-12-23', closed)).not.toBeNull();
    expect(settleWeek(bars, '2026-12-21', undefined, closed)).toBeNull();
    expect(settleWeek([...bars.slice(0, -1), bar(28, 90)], '2026-12-21', undefined, closed)).not.toBeNull();
});
