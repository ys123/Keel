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
import { getOrderGuide, reconcileOrderLeg } from '@/lib/actions/order-settings.actions';

const col = (name: string) => mongoose.connection.db!.collection(name);
// Monday 2027-02-08 08:00 New York: this week's buy date is today (funding day 8, d1 of the Jan cycle is
// 2027-01-11 and its last buy is 2027-02-08).
const NOW = new Date('2027-02-08T13:00:00Z');

beforeAll(startMemoryDb, 120_000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    await clearMemoryDb();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    await ensurePortfolios('user-a');
});
afterEach(() => vi.useRealTimers());

describe('L2-F6 same-day statement + posted fill keeps the ticket card and link entry', () => {
    it('guide pauses ordering but returns the ticket, and linking still works', async () => {
        // Morning: deposit 1020 in the ledger, statement reconciled at cash 1020 / 20 shares.
        await col('ledger_cash_flows').insertOne({
            userId: 'user-a', account: 'schwab', type: 'deposit', amountCents: 102_000,
            postedDate: '2027-02-08', effectiveDate: '2027-02-08', action: 'MoneyLink Transfer',
            description: '', sourceRef: 'dep', source: 'schwab_csv',
        });
        await col('ledger_fills').insertOne({
            userId: 'user-a', account: 'schwab', symbol: 'QQQI', qty: 20, price: 0, feesCents: 0, amountCents: 0,
            postedDate: '2027-01-11', effectiveDate: '2027-01-11', action: 'TRANSFER', description: '',
            sourceRef: 'opening', source: 'schwab_csv',
        });
        await col('ledger_statements').insertOne({
            userId: 'user-a', account: 'schwab', source: 'manual', asOf: '2027-02-08',
            cashCents: 102_000, positions: [{ symbol: 'QQQI', qty: 20 }], createdAt: NOW,
        });
        // Marked order today, then its fill posts: ledger cash 873 vs statement 1020 -> conflict pause.
        await col('behavior_events').insertOne({
            userId: 'user-a', type: 'order_placed', ref: '2027-02-08:schwab', date: '2027-02-08', at: NOW,
            data: { account: 'schwab', symbol: 'QQQI', carry: 0, ladder: false, budgetCents: 20_000,
                ticket: [{ limit: 5015, hundredths: 300, reserved: 15_045, duration: 'Day', state: 'open', fills: [] }] },
        });
        const { insertedId } = await col('ledger_fills').insertOne({
            userId: 'user-a', account: 'schwab', symbol: 'QQQI', qty: 3, price: 49, feesCents: 0, amountCents: -14_700,
            postedDate: '2027-02-08', effectiveDate: '2027-02-08', action: 'Buy', description: '',
            sourceRef: 'fill-today', source: 'schwab_csv',
        });

        const guide = await getOrderGuide('QQQI');
        expect(guide.failed).toBe(true);
        expect(guide.reconciliationConflict).toBe(true);
        expect(guide.cashCents).toBeNull();
        // The card must not vanish: ticket + candidate execution + reservation are present for linking.
        expect(guide.tickets).toHaveLength(1);
        expect(guide.tickets![0].date).toBe('2027-02-08');
        expect(guide.executions?.map((e) => e.id)).toContain(String(insertedId));
        expect(guide.reservations?.['2027-02-08']).toBe(15_045);
        expect(guide.version).toBeTypeOf('number');

        // Linking (bookkeeping, no money moves) succeeds during the pause.
        const ok = await reconcileOrderLeg({ account: 'schwab', date: '2027-02-08',
            version: guide.version!, index: 0, state: 'open', fills: [String(insertedId)] });
        expect(ok).toBe(true);
        const after = await getOrderGuide('QQQI');
        expect(after.tickets![0].legs[0].fills).toEqual([String(insertedId)]);
        expect(after.reservations?.['2027-02-08']).toBe(0);
    });
});
