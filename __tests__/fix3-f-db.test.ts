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
import { accountCash } from '@/lib/ledger/account-cash';
import { runIbkrSync } from '@/lib/ibkr/sync';

const col = (name: string) => mongoose.connection.db!.collection(name);
// Wednesday 2026-12-16 08:00 New York; this week's buy date is Mon 2026-12-14.
const WED = new Date('2026-12-16T13:00:00Z');

beforeAll(startMemoryDb, 120_000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    await clearMemoryDb();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(WED);
    await ensurePortfolios('user-a');
});
afterEach(() => vi.useRealTimers());

const flow = (extra: Record<string, unknown>) => col('ledger_cash_flows').insertOne({
    userId: 'user-a', account: 'schwab', type: 'deposit', amountCents: 100000,
    postedDate: '2026-12-08', effectiveDate: '2026-12-08', action: 'MoneyLink Transfer',
    description: '', sourceRef: 'dep-1', source: 'schwab_csv', ...extra,
});
const statement = (asOf: string, cashCents: number) =>
    col('ledger_statements').insertOne({ userId: 'user-a', account: 'schwab', source: 'manual', asOf, cashCents, positions: [], createdAt: WED });

describe('N4 S4-3 a second mark with a different symbol is not a silent ok', () => {
    it('same symbol repeats idempotently, different symbol/carry is refused', async () => {
        expect(await markOrderPlaced('2026-12-14', 'QQQI', { carry: 0, ladder: false })).toEqual({ ok: true });
        expect(await markOrderPlaced('2026-12-14', 'QQQI', { carry: 0, ladder: false })).toEqual({ ok: true });
        expect(await markOrderPlaced('2026-12-14', 'SCHD', { carry: 0, ladder: false })).toEqual({ ok: false });
        expect(await markOrderPlaced('2026-12-14', 'QQQI', { carry: 0, ladder: true })).toEqual({ ok: false });
        const g = await getOrderGuide('QQQI');
        expect(g.activity?.placed).toEqual([{ date: '2026-12-14', symbol: 'QQQI', carry: 0, ladder: false }]);
    });
});

describe('N4 S5 an old GTC fill this week is not this week\'s filled, even with a mark', () => {
    it('eligible-for-prior unlinked fill reports priorOrderFilled, not filled', async () => {
        await flow({});
        await col('behavior_events').insertMany([
            { userId: 'user-a', type: 'order_placed', ref: '2026-12-07:schwab', date: '2026-12-07', at: WED,
                data: { account: 'schwab', symbol: 'QQQI', carry: 0, ladder: true, ticket: [
                    { limit: 5015, hundredths: 300, reserved: 15045, duration: 'Day', state: 'open', fills: [] },
                    { limit: 5015, hundredths: 300, reserved: 15045, duration: 'GTC', state: 'open', fills: [] },
                ] } },
            // This week's own mark, recorded before the fill was imported.
            { userId: 'user-a', type: 'order_placed', ref: '2026-12-14:schwab', date: '2026-12-14', at: WED,
                data: { account: 'schwab', symbol: 'QQQI', carry: 0, ladder: false } },
        ]);
        await col('ledger_fills').insertOne({
            userId: 'user-a', account: 'schwab', symbol: 'QQQI', qty: 3, price: 50, feesCents: 0, amountCents: -15000,
            postedDate: '2026-12-15', effectiveDate: '2026-12-15', action: 'Buy', description: '', sourceRef: 'f1', source: 'schwab_csv',
        });
        const g = await getOrderGuide('QQQI');
        expect(g).toMatchObject({ placed: true, filled: false, priorOrderFilled: true, weekBuy: true });
    });
});

describe('N6 B-10 mixed sources: manual credits need statement cover', () => {
    it('one broker row does not exempt an uncovered manual deposit', async () => {
        await flow({});
        await flow({ amountCents: 50000, source: 'manual', sourceRef: 'dep-manual', postedDate: '2026-12-09', effectiveDate: '2026-12-09' });
        const g = await getOrderGuide('QQQI');
        expect(g.cashCents).toBeNull();
        expect(g.cashEvidence).toBe('manual');
        // A statement covering the manual credit reconciles it.
        await statement('2026-12-11', 150000);
        expect((await getOrderGuide('QQQI')).cashCents).toBe(150000);
    });
    it('a manual credit after the statement is unreconciled until covered', async () => {
        await flow({});
        await statement('2026-12-11', 100000);
        await flow({ amountCents: 10000, source: 'manual', sourceRef: 'dep-manual-2', postedDate: '2026-12-14', effectiveDate: '2026-12-14' });
        const g = await getOrderGuide('QQQI');
        expect(g.cashCents).toBeNull();
        expect(g.cashEvidence).toBe('manual');
    });
    it('a manual debit after the statement only lowers cash and does not pause', async () => {
        await flow({});
        await statement('2026-12-11', 100000);
        await flow({ type: 'other', amountCents: -1000, source: 'manual', sourceRef: 'fee-manual', postedDate: '2026-12-14', effectiveDate: '2026-12-14', action: 'Fee' });
        expect((await getOrderGuide('QQQI')).cashCents).toBe(99000);
    });
});

describe('B-1 legacy taxed IBKR fill backfills its tax on reimport', () => {
    const xml = '<FlexQueryResponse><FlexStatements><FlexStatement accountId="SIM" toDate="20261216"><Trades>' +
        '<Trade tradeID="T" symbol="AAA" tradeDate="20261214" buySell="BUY" assetCategory="STK" currency="USD" quantity="2" tradePrice="50" netCash="-102" ibCommission="0" taxes="-2"/>' +
        '</Trades><CashTransactions><CashTransaction currency="USD" dateTime="20261208" transactionID="D" type="Deposits/Withdrawals" amount="500"/></CashTransactions>' +
        '<Transfers/><CorporateActions/></FlexStatement></FlexStatements></FlexQueryResponse>';
    it('reimporting the same Flex stores taxesCents and unpauses cash', async () => {
        // Legacy row as the old importer stored it: no taxesCents.
        await col('ledger_cash_flows').insertOne({ userId: 'user-a', account: 'ibkr', type: 'deposit', amountCents: 50000,
            postedDate: '2026-12-08', effectiveDate: '2026-12-08', symbol: '', action: 'Deposits/Withdrawals', description: '', sourceRef: 'ibkr:cash:D', source: 'ibkr_flex' });
        await col('ledger_fills').insertOne({ userId: 'user-a', account: 'ibkr', symbol: 'AAA', qty: 2, price: 50, feesCents: 0,
            amountCents: -10200, postedDate: '2026-12-14', effectiveDate: '2026-12-14', action: 'BUY', description: '', sourceRef: 'ibkr:trade:T', source: 'ibkr_flex' });
        expect((await accountCash(mongoose, 'user-a', 'ibkr', '2026-12-16')).cash).toBeNull();
        expect(await runIbkrSync('user-a', { fileName: 'f.xml', xml })).toMatchObject({ ok: true, added: 0 });
        const stored = await col('ledger_fills').findOne({ sourceRef: 'ibkr:trade:T' });
        expect(stored?.taxesCents).toBe(200);
        expect((await accountCash(mongoose, 'user-a', 'ibkr', '2026-12-16')).cash).toBe(39800);
    });
});
