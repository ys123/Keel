import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/better-auth/auth', () => ({
    requireUserId: async () => 'user-a',
    requireUserIdForRead: async () => 'user-a',
}));

import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { ensurePortfolios } from '@/lib/portfolio';
import { getOrderGuide, markOrderPlaced } from '@/lib/actions/order-settings.actions';
import { dividendCredit } from '@/lib/order-budget';
import { buyDates } from '@/lib/nyse-calendar';

const col = (name: string) => mongoose.connection.db!.collection(name);
// Wednesday 2026-12-16, 08:00 in New York; this week's buy date is 2026-12-14.
const NOW = new Date('2026-12-16T13:00:00Z');
const dates = buyDates(2026, 12);

beforeAll(startMemoryDb, 120_000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    await clearMemoryDb();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    await ensurePortfolios('user-a');
    await col('ledger_imports').insertOne({ userId: 'user-a', account: 'schwab', source: 'schwab_csv', fileName: 'a.csv', fileSha256: 'x', added: 1, skipped: 0, warnings: [], createdAt: NOW });
});
afterEach(() => vi.useRealTimers());

const deposit = (amountCents: number, date = '2026-12-08') => col('ledger_cash_flows').insertOne({
    userId: 'user-a', account: 'schwab', type: 'deposit', amountCents,
    postedDate: date, effectiveDate: date, action: 'MoneyLink Transfer', description: '', sourceRef: 'dep-' + date, source: 'schwab_csv',
});
const fill = (extra: Record<string, unknown>) => col('ledger_fills').insertOne({
    userId: 'user-a', account: 'schwab', symbol: 'QQQI', qty: 3, price: 50, feesCents: 0, amountCents: -15000,
    postedDate: '2026-12-15', effectiveDate: '2026-12-15', action: 'Buy', description: '', sourceRef: 'f1', source: 'schwab_csv', ...extra,
});

describe('C-01 DRIP legs posted in this cycle pair with their dividend', () => {
    it('effective last cycle, posted this cycle: no reserve, opening principal intact', async () => {
        await col('portfolios').updateOne({ userId: 'user-a', id: 'schwab' }, { $set: { reinvestmentMode: 'drip', rolloverMode: 'all' } });
        await deposit(100000, '2026-11-02');
        const leg = { userId: 'user-a', account: 'schwab', symbol: 'QQQI', postedDate: '2026-12-14', effectiveDate: '2026-11-30', description: '', source: 'schwab_csv' };
        await col('ledger_cash_flows').insertMany([
            { ...leg, type: 'distribution', amountCents: 10000, action: 'Reinvest Dividend', sourceRef: 'div' },
            { ...leg, type: 'other', amountCents: -3000, action: 'NRA Tax Adj', sourceRef: 'tax' },
        ]);
        await fill({ qty: 1.4, amountCents: -7000, reinvestment: true, action: 'Reinvest Shares', postedDate: '2026-12-14', effectiveDate: '2026-11-30', sourceRef: 'drip' });
        const g = await getOrderGuide('QQQI');
        expect(g.failed).toBeFalsy();
        expect(g.activity?.reinvestments).toEqual([{ date: '2026-12-14', spent: 7000 }]);
        expect(dividendCredit(g.activity!, dates[0], g.next!)).toBe(0);
        expect(g.opening).toMatchObject({ principal: 100000, dividends: 0 });
        expect(g.cashCents).toBe(100000);
    });
});

describe('C-02 a contradictory fill after the last statement pauses the guide', () => {
    it('old statement does not clear it; corrected net or a covering statement does', async () => {
        await deposit(100000);
        const statement = (asOf: string, cashCents: number, positions: { symbol: string; qty: number }[] = []) =>
            col('ledger_statements').insertOne({ userId: 'user-a', account: 'schwab', source: 'manual', asOf, cashCents, positions, createdAt: NOW });
        await statement('2026-12-11', 100000);
        const { insertedId } = await fill({ qty: 19, amountCents: -9500, effectiveDate: '2026-12-14', postedDate: '2026-12-14' });
        let g = await getOrderGuide('QQQI');
        expect(g).toMatchObject({ failed: true, reconciliationConflict: true, contradictoryFill: true, cashCents: null });
        // Re-uploading the same old statement changes nothing.
        await statement('2026-12-11', 100000);
        g = await getOrderGuide('QQQI');
        expect(g).toMatchObject({ failed: true, contradictoryFill: true });
        // Corrected to the real net debit: cash is 50, guide resumes.
        await col('ledger_fills').updateOne({ _id: insertedId }, { $set: { amountCents: -95000 } });
        g = await getOrderGuide('QQQI');
        expect(g.failed).toBeFalsy();
        expect(g.cashCents).toBe(5000);
        // Or the broker statement covering that day confirms cash and shares as booked.
        await col('ledger_fills').updateOne({ _id: insertedId }, { $set: { amountCents: -9500 } });
        await statement('2026-12-15', 90500, [{ symbol: 'QQQI', qty: 19 }]);
        g = await getOrderGuide('QQQI');
        expect(g.failed).toBeFalsy();
        expect(g.cashCents).toBe(90500);
    });
});

describe('C-04 / C-20 an old GTC order filling this week', () => {
    const ticket = (fills: string[]) => col('behavior_events').insertOne({
        userId: 'user-a', type: 'order_placed', ref: dates[0] + ':schwab', date: dates[0], at: NOW,
        data: { account: 'schwab', symbol: 'QQQI', carry: 0, ladder: true, ticket: [
            { limit: 5015, hundredths: 300, reserved: 15045, duration: 'Day', state: 'open', fills: [] },
            { limit: 5015, hundredths: 300, reserved: 15045, duration: 'GTC', state: 'open', fills },
        ] },
    });
    it.each([true, false])('linked=%s: not this week’s placed/filled, still blocks a new mark, broker id carried', async (linked) => {
        await deposit(100000);
        const { insertedId } = await fill({ brokerOrderId: '41' });
        await ticket(linked ? [String(insertedId)] : []);
        const g = await getOrderGuide('QQQI');
        expect(g.buyDate).toBe('2026-12-14');
        expect(g).toMatchObject({ filled: false, placed: false, priorOrderFilled: true, weekBuy: true });
        expect(g.executions?.[0]).toMatchObject({ brokerOrderId: '41' });
        expect(await markOrderPlaced('2026-12-14', 'QQQI')).toEqual({ ok: false });
    });
    it('a plain manual buy this week still counts as this week’s fill', async () => {
        await deposit(100000);
        await fill({});
        const g = await getOrderGuide('QQQI');
        expect(g).toMatchObject({ filled: true, placed: true, priorOrderFilled: false, weekBuy: true });
    });
});
