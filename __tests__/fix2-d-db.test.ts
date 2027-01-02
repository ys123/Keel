// PR#177 batch D (L6-S1/S4): month-amount confirmations are stamped by the server on save,
// a browser-supplied history is never trusted, and concurrent off-plan syncs serialize.
import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'audit', requireUserIdForRead: async () => 'audit' }));
import { getOrderSettings, saveOrderSettings } from '@/lib/actions/order-settings.actions';
import { readOrderSettings } from '@/lib/order-settings-store';
import { syncOffPlanFills } from '@/lib/behavior-review';
import { ensurePortfolios } from '@/lib/portfolio';

beforeAll(startMemoryDb, 120000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-02T20:00:00Z')); // 2027-01-02 in New York
    await clearMemoryDb();
    await ensurePortfolios('audit');
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('L6-S1 month history stamping', () => {
    it('confirming a past cycle today stamps today; forged history is dropped', async () => {
        const forged = { month: { '2026-11': '1000' }, monthHistory: { '2026-11': [{ at: '2026-11-01', cents: 100000 }] } };
        expect(await saveOrderSettings(forged)).toEqual({ ok: true });
        const settings = await readOrderSettings('audit');
        expect(settings.monthHistory).toEqual({ '2026-11': [{ at: '2027-01-02', cents: 100000 }] });
        // the browser-facing read never carries the history back out
        expect((await getOrderSettings())?.monthHistory).toBeUndefined();
    });
    it('clearing later appends, never rewrites; an unchanged save stamps nothing new', async () => {
        await saveOrderSettings({ month: { '2027-01': '500' } });
        const rev = (await getOrderSettings())?.revision;
        await saveOrderSettings({ month: { '2027-01': '500' }, revision: rev });
        expect((await readOrderSettings('audit')).monthHistory?.['2027-01']).toHaveLength(1);
        vi.setSystemTime(new Date('2027-02-10T20:00:00Z'));
        await saveOrderSettings({ month: {}, revision: (await getOrderSettings())?.revision });
        expect((await readOrderSettings('audit')).monthHistory?.['2027-01']).toEqual([
            { at: '2027-01-02', cents: 50000 }, { at: '2027-02-10', cents: 0 },
        ]);
    });
});

describe('L6-S4 concurrent off-plan syncs', () => {
    it('two simultaneous syncs both settle and leave one consistent event set', async () => {
        await Promise.all([syncOffPlanFills('audit'), syncOffPlanFills('audit'), syncOffPlanFills('audit')]);
        const events = await mongoose.connection.db!.collection('behavior_events').find({ userId: 'audit' }).toArray();
        const keys = events.map((e) => `${e.type}:${e.ref}`);
        expect(new Set(keys).size).toBe(keys.length);
    });
});
