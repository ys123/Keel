// R56, B198: on Power the IEX average is worked out once per buy fill and only that number is stored; no minute bar
// lands in any collection. Starter fetches nothing.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'user-a', requireUserIdForRead: async () => 'user-a' }));
vi.mock('@/lib/plan-schedule', () => ({ readPlanSchedule: async () => ({ funding: [], closed: new Set() }) }));
const settingsMock = vi.hoisted(() => ({ month: {} as Record<string, string> }));
vi.mock('@/lib/order-settings-store', () => ({ readOrderSettings: async () => ({ month: settingsMock.month, over: {}, sym: 'QQQI', manual: {}, plan: 'single', mode: 'whole', closed: [], recent: [] }) }));
vi.mock('@/lib/policy-store', () => ({ readPolicyVersions: async () => [] }));
const creds = vi.hoisted(() => ({ value: { key: 'k', plan: 'power' as 'power' | 'starter' } }));
vi.mock('@/lib/secrets/api-keys', () => ({ getTiingoCredentials: async () => creds.value }));
const iexDay = vi.hoisted(() => vi.fn());
vi.mock('@/lib/market/tiingo', () => ({ getTiingoIexDay: iexDay }));

import mongoose from 'mongoose';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { fillModel } from '@/database/models/ledger.model';
import { marketDailyBarModel } from '@/database/models/market-daily-bar.model';
import { saveReceiptCheck } from '@/lib/actions/receipt.actions';
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
import { getFillQuality } from '@/lib/review/store';
import { lastCompleteSession } from '@/lib/market/freshness';
import { addDays, buyDates, nowInNewYork, shiftMonth } from '@/lib/nyse-calendar';
import { cycleOf } from '@/lib/review/cycle';
import { lastTradingDayOfWeek } from '@/lib/shadow/simulate';
import { behaviorEventModel } from '@/database/models/behavior-event.model';

beforeAll(startMemoryDb, 120_000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    await clearMemoryDb();
    iexDay.mockReset();
    creds.value = { key: 'k', plan: 'power' };
    settingsMock.month = {};
});

const day = lastCompleteSession();

async function seed() {
    const db = mongoose;
    await fillModel(db).create({
        userId: 'user-a', account: 'schwab', postedDate: day, effectiveDate: day, amountCents: -50_200, sourceRef: 'r1', source: 'manual',
        symbol: 'QQQI', qty: 10, price: 50.2,
    });
    const bars = [];
    for (let k = 40; k >= 1; k--) bars.push({ symbol: 'QQQI', date: addDays(day, -k), open: 50, high: 50, low: 50, close: 50, volume: 1, adjClose: 50, divCash: 0, splitFactor: 1, source: 'tiingo', fetchedAt: new Date() });
    bars.push({ symbol: 'QQQI', date: day, open: 50, high: 51, low: 49, close: 50.6, volume: 1, adjClose: 50.6, divCash: 0, splitFactor: 1, source: 'tiingo', fetchedAt: new Date() });
    await marketDailyBarModel(db).insertMany(bars);
}

describe('IEX average storage (B198)', () => {
    it('Power: one fetch, one number stored, no minute bars anywhere', async () => {
        await seed();
        const before = await marketDailyBarModel(mongoose).countDocuments();
        iexDay.mockResolvedValue([
            { time: '09:30', open: 50, high: 51, low: 49, close: 50, volume: 100 },
            { time: '09:35', open: 50, high: 52, low: 50, close: 51, volume: 300 },
        ]);
        const view = await getFillQuality();
        expect(iexDay).toHaveBeenCalledTimes(1);
        expect(iexDay).toHaveBeenCalledWith('QQQI', day);
        expect(view.rows).toHaveLength(1);
        expect(view.rows[0].iexVwap).toBeCloseTo(50.75, 10);
        expect(view.rows[0].vsOpenPct).toBeCloseTo(0.4, 10);
        expect(view.rows[0].vsTypicalPct).toBeCloseTo(0, 10);

        const docs = await mongoose.connection.db!.collection('review_fill_quality').find({}, { projection: { _id: 0 } }).toArray();
        expect(docs).toHaveLength(1);
        expect(Object.keys(docs[0]).sort()).toEqual(['attemptedAt', 'date', 'fillId', 'iexVwap', 'symbol', 'userId']);
        expect(docs[0].iexVwap).toBeCloseTo(50.75, 10);
        // market_daily_bars unchanged and no collection holds a minute bar
        expect(await marketDailyBarModel(mongoose).countDocuments()).toBe(before);
        for (const c of await mongoose.connection.db!.collections()) {
            expect(await c.countDocuments({ time: { $exists: true } })).toBe(0);
            expect(await c.countDocuments({ bars: { $exists: true } })).toBe(0);
        }
        // the next load reads the stored number and fetches nothing
        await getFillQuality();
        expect(iexDay).toHaveBeenCalledTimes(1);
    });

    it('nothing from IEX → stored as empty and not tried again', async () => {
        await seed();
        iexDay.mockResolvedValue([]);
        expect((await getFillQuality()).rows[0].iexVwap).toBeNull();
        await getFillQuality();
        expect(iexDay).toHaveBeenCalledTimes(1);
    });

    it('a failed request (budget, 429, network) stores nothing, so the next load tries again', async () => {
        await seed();
        iexDay.mockResolvedValue(null);
        expect((await getFillQuality()).rows[0].iexVwap).toBeNull();
        expect(await mongoose.connection.db!.collection('review_fill_quality').countDocuments()).toBe(0);
        iexDay.mockResolvedValue([{ high: 51, low: 49, close: 50, volume: 100 }]);
        expect((await getFillQuality()).rows[0].iexVwap).toBeCloseTo(50, 10);
        expect(iexDay).toHaveBeenCalledTimes(2);
    });

    it('/ledger (fetchIex false) reads stored averages only', async () => {
        await seed();
        iexDay.mockResolvedValue([{ high: 51, low: 49, close: 50, volume: 100 }]);
        expect((await getFillQuality(false)).rows[0].iexVwap).toBeNull();
        expect(iexDay).not.toHaveBeenCalled();
    });

    it('Starter fetches nothing and the column stays empty', async () => {
        await seed();
        creds.value = { key: 'k', plan: 'starter' };
        const view = await getFillQuality();
        expect(iexDay).not.toHaveBeenCalled();
        expect(view.iex).toBe(false);
        expect(view.rows[0].vsIexPct).toBeNull();
        expect(await mongoose.connection.db!.collection('review_fill_quality').countDocuments()).toBe(0);
    });
});

// A recent cycle with at least two planned windows whose weeks have ended (never before the plan's first cycle).
function endedCycle() {
    const c = cycleOf(nowInNewYork().date, { funding: [], closed: new Set() });
    for (let k = 0; k >= -6; k--) {
        const [y, m] = shiftMonth(c.year, c.month, k);
        const dates = buyDates(y, m, new Set(), []).filter(d => lastTradingDayOfWeek(d, new Set()) <= day);
        if (dates.length >= 2) return { key: `${y}-${String(m).padStart(2, '0')}`, dates };
    }
    throw new Error('no ended cycle');
}

describe('receipt annotations', () => {
    it('only verifies a missing week in the active plan and preserves the ledger on verification and undo', async () => {
        const first = endedCycle().dates[0]; // a plan fill in that cycle: its later weeks are the missing ones
        await fillModel(mongoose).create({
            userId: 'user-a', account: 'schwab', postedDate: first, effectiveDate: first, amountCents: -5000, sourceRef: 'receipt1',
            source: 'manual', symbol: 'QQQI', qty: 1, price: 50,
        });
        const before = await getFillQuality(false);
        const missing = before.missed[0];
        expect(missing).toBeDefined();
        const save = (checked: boolean) => saveReceiptCheck('schwab', missing.date, missing.symbol, checked);
        expect(await saveReceiptCheck('ibkr', missing.date, missing.symbol, true)).toBe(false);
        expect(await saveReceiptCheck('schwab', missing.date, 'WRONG', true)).toBe(false);
        expect(await saveReceiptCheck('schwab', first, 'QQQI', true)).toBe(false);
        expect(await save(true)).toBe(true);
        expect(await save(true)).toBe(true);
        expect((await getFillQuality(false)).checked).toEqual([missing.date]);
        expect(await save(false)).toBe(true);
        expect((await getFillQuality(false)).checked).toEqual([]);
        expect(await fillModel(mongoose).countDocuments()).toBe(1);
        expect(await mongoose.connection.db!.collection('ledger_cash_flows').countDocuments()).toBe(0);
    });
});

describe('plan evidence denominator (G3 D3/B-14, C-11)', () => {
    it('no fills and no confirmed amount: no planned windows, nothing pending', async () => {
        const view = await getFillQuality(false);
        expect(view.plannedDates).toEqual([]);
        expect(view.missed).toEqual([]);
        expect(view.total.planned).toBe(0);
    });
    it('confirmed month amount with no fill yet: the first windows stay in the denominator', async () => {
        const prev = endedCycle();
        settingsMock.month = { [prev.key]: '1000' };
        const view = await getFillQuality(false);
        expect(view.total.planned).toBeGreaterThan(0);
        expect(view.missed.length).toBe(view.total.planned);
        expect(view.missed[0]).toMatchObject({ symbol: 'QQQI', status: 'pending', reason: 'no-next-buy' });
    });
    it('a saved ticket is the planned order even with the month amount cleared', async () => {
        const prev = endedCycle();
        const date = prev.dates[0];
        await behaviorEventModel(mongoose).create({ userId: 'user-a', type: 'order_placed', at: new Date(),
            ref: `${date}:schwab`, date, data: { account: 'schwab', symbol: 'QQQI',
                ticket: [{ duration: 'Day', limit: 5025, hundredths: 1200, reserved: 60300, state: 'open', fills: [] }] } });
        const view = await getFillQuality(false);
        const missed = view.missed.find(m => m.date === date);
        expect(missed).toMatchObject({ symbol: 'QQQI', limit: 5025, plannedShares: 12, basis: 'saved' });
        // later dates in that cycle have no evidence (no amount, no fill, no mark): out of the denominator
        expect(view.plannedDates).toEqual([date]);
    });
});
