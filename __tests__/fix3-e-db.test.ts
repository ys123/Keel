// Fix round 3 batch E, N2: protocol-store zero-buy evidence and shadow budget month amount must read
// the server-stamped monthHistory at the cycle/week point in time (monthEvidenceCents, as review/store
// does), not the current settings.month — backfilling a past month afterwards must not manufacture a
// denominator / shadow week, and clearing it afterwards must not revoke one.
import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';

const feed = vi.hoisted(() => ({
    bars: [] as { date: string; open: number; low: number; close: number; divCash?: number; splitFactor?: number }[],
}));
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'test', requireUserIdForRead: async () => 'test' }));
vi.mock('@/lib/plan-schedule', () => ({ readPlanSchedule: async () => ({ funding: [], closed: new Set() }) }));
vi.mock('@/lib/market/daily-bars', () => ({ getDailyBarsResult: async () => ({ bars: feed.bars }) }));
vi.mock('@/lib/market/reference', () => ({ orderAdjustment: async () => undefined }));
vi.mock('@/lib/chart/store', () => ({ readWithholding: async () => 0.3 }));

import { getReviewProtocol } from '@/lib/review/protocol-store';
import { getShadowProgress } from '@/lib/shadow/store';
import type { CycleRow } from '@/lib/review/cycle';

const col = (name: string) => mongoose.connection.db!.collection(name);
beforeAll(startMemoryDb, 120000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    feed.bars = [];
    await clearMemoryDb();
});
afterEach(() => vi.useRealTimers());

const seedSettings = (settings: Record<string, unknown>) =>
    col('order_settings').insertOne({ userId: 'test', settings });

// One bought cycle, 2027-03. A 2026-12 zero-buy cycle joins the denominator only on Dec evidence
// (Jan/Feb have none and must not be invented — N1 through the production path).
const marchRow: CycleRow = {
    key: '2027-03', d1: '2027-03-09', next: '2027-04-09', account: 'etf' as CycleRow['account'], symbol: 'QQQI',
    status: 'done', buys: 4, offPlan: 0, qty: 10, feesCents: 0, avgA: 100, avgB: 100, p1: 99.9,
    tradingDays: 20, timingUsd: 0, splitVsLumpUsd: -1, markupWindow: 500, onPlan: true,
};
const protocolView = () => getReviewProtocol({
    cycles: { rows: [marchRow], idleTotals: { waitDays: null } } as never, annual: null, behavior: null,
});

it('N2 protocol: backfilling the 2026-12 month amount in March does not manufacture a Dec zero-buy denominator', async () => {
    vi.setSystemTime(new Date('2027-04-20T20:00:00Z'));
    await seedSettings({
        month: { '2026-12': '1000' },
        monthHistory: { '2026-12': [{ at: '2027-03-01', cents: 100000 }] }, // typed long after the Dec cycle ended
    });
    const view = await protocolView();
    expect(view.cycleSamples.zeroBuyCycles).toBe(0);
});

it('N2 protocol: clearing the 2026-12 month amount in March does not revoke the Dec evidence', async () => {
    vi.setSystemTime(new Date('2027-04-20T20:00:00Z'));
    await seedSettings({
        month: {},
        monthHistory: { '2026-12': [{ at: '2026-12-01', cents: 100000 }, { at: '2027-03-01', cents: 0 }] },
    });
    const view = await protocolView();
    expect(view.cycleSamples.zeroBuyCycles).toBe(1); // Dec only; Jan/Feb have no evidence (N1)
});

// One settled shadow week, buy date Mon 2027-01-11, no marked budget: the budget evidence is the
// confirmed 2027-01 month amount allocated to that date, as it stood at that week's end.
async function seedShadowWeek() {
    feed.bars = ['2027-01-08', '2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15']
        .map((date) => ({ date, open: 100, low: 100, close: 100 }));
    await col('shadow_predictions').insertOne({
        signal: 'ladder', symbol: 'QQQI', weekStart: '2027-01-11', buyDate: '2027-01-11',
        referenceCents: 10000, markup: 0.003, predictedLimit: 10030,
        predictedLadder: [
            { leg: 1, weight: 0.5, offset: 0.003, limitCents: 10030 },
            { leg: 2, weight: 0.3, offset: -0.01, limitCents: 9900 },
            { leg: 3, weight: 0.2, offset: -0.02, limitCents: 9800 },
        ],
        ruleFillPrice: 10000, shadowFillPrice: 9900, createdAt: new Date(), settledAt: new Date(),
    });
    vi.setSystemTime(new Date('2027-02-01T20:00:00Z'));
}

it('N2 shadow: backfilling the 2027-01 month amount after the week does not manufacture a budget week', async () => {
    await seedShadowWeek();
    await seedSettings({
        month: { '2027-01': '1200' },
        monthHistory: { '2027-01': [{ at: '2027-02-01', cents: 120000 }] }, // after the buy week's end
    });
    const [progress] = await getShadowProgress();
    expect(progress.weeks).toBe(0);
    expect(progress.executableExcludedWeeks).toBe(1);
});

it('N2 shadow: clearing the 2027-01 month amount after the week does not revoke its budget', async () => {
    await seedShadowWeek();
    await seedSettings({
        month: {},
        monthHistory: { '2027-01': [{ at: '2026-12-20', cents: 120000 }, { at: '2027-02-01', cents: 0 }] },
    });
    const [progress] = await getShadowProgress();
    expect(progress.weeks).toBe(1);
    expect(progress.executableExcludedWeeks).toBe(0);
});
