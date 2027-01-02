import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/market/reference', () => ({
    getReference: async (symbol: string) => ({ symbol, date: '2026-12-11', closeCents: 5000, markup: 0.005,
        gaps: 500, window: 500, source: 'tiingo', freshness: { stale: false, lastDate: '2026-12-11' },
        adjustmentUnknown: true }),
}));
vi.mock('@/lib/better-auth/auth', () => ({
    requireUserId: async () => 'user-a',
    requireUserIdForRead: async () => 'user-a',
}));

import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { getOrderGuide, markOrderPlaced, reconcileOrderLeg } from '@/lib/actions/order-settings.actions';

const col = (name: string) => mongoose.connection.db!.collection(name);
// Wednesday 2026-12-16, 08:00 in New York
const NOW = new Date('2026-12-16T13:00:00Z');

beforeAll(startMemoryDb, 120_000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    await clearMemoryDb();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const fill = (date: string, extra: Record<string, unknown> = {}) => ({
    userId: 'user-a', account: 'schwab', symbol: 'QQQI', qty: 4, price: 50, feesCents: 0, amountCents: -20_000,
    postedDate: date, effectiveDate: date, action: 'Buy', description: '', sourceRef: `f-${date}`, source: 'schwab_csv', ...extra,
});

describe('the order guide carries what the card’s guards need (R39, B129, B130)', () => {
    it('last Schwab import date and ledger cash (deposits less buys)', async () => {
        await col('ledger_imports').insertOne({ userId: 'user-a', account: 'schwab', source: 'schwab_csv', fileName: 'a.csv', fileSha256: 'x', added: 1, skipped: 0, warnings: [], createdAt: new Date('2026-12-10T15:00:00Z') });
        await col('ledger_cash_flows').insertOne({ userId: 'user-a', account: 'schwab', type: 'deposit', amountCents: 100_000, postedDate: '2026-12-08', effectiveDate: '2026-12-08', action: 'MoneyLink Transfer', description: '', sourceRef: 'd1', source: 'schwab_csv' });
        await col('ledger_fills').insertOne(fill('2026-12-09'));
        // IBKR money is a separate account: never counted as Schwab cash
        await col('ledger_cash_flows').insertOne({ userId: 'user-a', account: 'ibkr', type: 'deposit', amountCents: 999_999, postedDate: '2026-12-08', effectiveDate: '2026-12-08', action: 'Deposit', description: '', sourceRef: 'i1', source: 'ibkr_flex' });
        const g = await getOrderGuide('QQQI');
        expect(g.importState).toEqual({ state: 'ok', days: 6 });
        expect(g.lastImport).toBe('2026-12-10');
        expect(g.cashCents).toBe(80_000);
    });

    it('an import 36 days old is stale; never imported is "never" with unknown cash', async () => {
        expect((await getOrderGuide('QQQI')).importState).toEqual({ state: 'never', days: null });
        expect((await getOrderGuide('QQQI')).cashCents).toBeNull();
        await col('ledger_imports').insertOne({ userId: 'user-a', account: 'schwab', source: 'schwab_csv', fileName: 'a.csv', fileSha256: 'x', added: 1, skipped: 0, warnings: [], createdAt: new Date('2026-11-10T15:00:00Z') });
        expect((await getOrderGuide('QQQI')).importState).toEqual({ state: 'stale', days: 36 });
        // an IBKR import doesn't count as a Schwab one
        await col('ledger_imports').insertOne({ userId: 'user-a', account: 'ibkr', source: 'ibkr_flex', fileName: 'f.xml', fileSha256: 'y', added: 1, skipped: 0, warnings: [], createdAt: new Date('2026-12-15T15:00:00Z') });
        expect((await getOrderGuide('QQQI')).importState.state).toBe('stale');
    });
});

describe('cycle ledger boundaries and order markers', () => {
    it('only paid ETF debits enter the pool; cash includes net proceeds but excludes future records', async () => {
        await col('ledger_cash_flows').insertMany([
            { userId: 'user-a', account: 'schwab', amountCents: 100000, type: 'deposit', effectiveDate: '2026-12-08', sourceRef: 'deposit' },
            { userId: 'user-a', account: 'schwab', amountCents: 1445, type: 'distribution', effectiveDate: '2026-12-14', sourceRef: 'income' },
            { userId: 'user-b', account: 'schwab', amountCents: 420000, type: 'deposit', effectiveDate: '2026-12-08', sourceRef: 'other' },
            { userId: 'user-a', account: 'schwab', amountCents: 40000, type: 'deposit', effectiveDate: '2026-12-17', sourceRef: 'future' },
        ]);
        await col('ledger_fills').insertMany([
            fill('2026-12-09', { qty: 3, amountCents: -15005, feesCents: 5 }),
            fill('2026-12-14', { amountCents: -20000, symbol: 'SCHD' }),
            fill('2026-12-14', { qty: -1, price: 53, amountCents: 5300, sourceRef: 'sale' }),
            fill('2026-12-15', { qty: 1, price: 0, amountCents: 0, sourceRef: 'transfer' }),
            fill('2026-12-15', { userId: 'user-b', sourceRef: 'other-user' }),
            fill('2026-12-15', { account: 'ibkr', sourceRef: 'other-portfolio' }),
            fill('2026-12-17', { sourceRef: 'future' }),
        ]);
        const g = await getOrderGuide('QQQI');
        expect(g.cashCents).toBe(100000 + 1445 - 15005 - 20000 + 5300);
        expect(g.activity?.buys.sort((a, b) => a.date.localeCompare(b.date))).toEqual([
            { date: '2026-12-09', symbol: 'QQQI', spent: 15005 },
            { date: '2026-12-14', symbol: 'SCHD', spent: 20000 },
        ]);
        expect(g.filled).toBe(false);
        expect((await getOrderGuide('SCHD')).filled).toBe(true);
    });

    it('records one user-scoped mark per buy, rejects non-plan dates and invalid carry values', async () => {
        const day = '2026-12-14';
        for (const carry of [-1, 1.2, NaN, Infinity, 2 ** 54, 10_000]) {
            expect(await markOrderPlaced(day, 'QQQI', { carry, ladder: false })).toEqual({ ok: false });
        }
        expect(await markOrderPlaced('2026-12-21', 'SCHD')).toEqual({ ok: false });
        expect(await markOrderPlaced(day, 'bad symbol')).toEqual({ ok: false });
        expect(await col('behavior_events').countDocuments()).toBe(0);
        await col('behavior_events').insertMany([
            { userId: 'user-b', type: 'order_placed', ref: day, data: { symbol: 'ABC' } },
            { userId: 'user-a', type: 'order_placed', ref: '2026-12-09', data: { symbol: 'ABC', account: 'ibkr' } },
        ]);
        expect((await getOrderGuide('QQQI')).activity?.placed).toEqual([]);
        for (let i = 0; i < 2; i++) expect(await markOrderPlaced(day, 'QQQI', { carry: 0, ladder: true })).toEqual({ ok: true });
        expect((await getOrderGuide('QQQI')).activity?.placed).toEqual([{ date: day, symbol: 'QQQI', carry: 0, ladder: true }]);
    });

    it('uses the new cycle on d1 in a split week and does not reuse Monday’s fill', async () => {
        vi.setSystemTime(new Date('2027-02-09T14:00:00Z'));
        await col('ledger_fills').insertOne(fill('2027-02-08'));
        expect(await getOrderGuide('QQQI')).toMatchObject({ buyDate: '2027-02-09', filled: false, placed: false });
        expect(await markOrderPlaced('2027-02-08', 'QQQI')).toEqual({ ok: false });
        // Same-day marking without a ticket is refused (B-8); with one it records.
        expect(await markOrderPlaced('2027-02-09', 'QQQI')).toEqual({ ok: false });
        await col('ledger_cash_flows').insertOne({ userId: 'user-a', account: 'schwab', type: 'deposit', amountCents: 100000,
            postedDate: '2027-02-01', effectiveDate: '2027-02-01', action: 'Deposit', description: '', sourceRef: 'dep-d1', source: 'schwab_csv' });
        const g = await getOrderGuide('QQQI');
        expect(await markOrderPlaced('2027-02-09', 'QQQI', { account: 'schwab', version: g.version!, carry: 0, ladder: false,
            ticket: [{ duration: 'Day', hundredths: 100, limit: 5015, reserved: 5015 }], budgetCents: 5015,
            actionAttested: { source: 'Schwab quote page' } })).toEqual({ ok: true });
    });

    it('limits merged principal to the previous budget less actual debits', async () => {
        vi.setSystemTime(new Date('2027-02-09T14:00:00Z'));
        await col('order_settings').insertOne({ userId: 'user-a', settings: { month: { '2027-01': '500' } },
            boundary: { '2027-02-08': { choice: 'merge' } } });
        await col('ledger_fills').insertOne(fill('2027-01-11', { qty: 9, amountCents: -45005, feesCents: 5 }));
        const day = '2027-02-09';
        await col('ledger_cash_flows').insertOne({ userId: 'user-a', account: 'schwab', type: 'deposit', amountCents: 100000,
            postedDate: '2027-02-01', effectiveDate: '2027-02-01', action: 'Deposit', description: '', sourceRef: 'dep-merge', source: 'schwab_csv' });
        const ticket = [{ duration: 'Day' as const, hundredths: 100, limit: 5015, reserved: 5015 }];
        const mark = async (carry: number) => markOrderPlaced(day, 'QQQI', { account: 'schwab',
            version: (await getOrderGuide('QQQI')).version!, carry, ladder: false, ticket, budgetCents: 5015,
            actionAttested: { source: 'Schwab quote page' } });
        expect(await mark(4996)).toEqual({ ok: false });
        expect(await mark(4995)).toEqual({ ok: true });
        expect((await getOrderGuide('QQQI')).activity?.placed[0].carry).toBe(4995);
    });
});

describe('dividend credits are actual posted ETF cash in this user’s portfolio', () => {
    it('filters prior/future posting, other portfolios and other users; does not mark a DRIP as filled', async () => {
        await getOrderGuide('QQQI');
        await col('portfolios').updateOne({ userId: 'user-a', id: 'schwab' }, { $set: { reinvestmentMode: 'dca' } });
        await col('ledger_imports').insertOne({ userId: 'user-a', account: 'schwab', source: 'schwab_csv', fileName: 'a.csv', fileSha256: 'x', added: 1, skipped: 0, warnings: [], createdAt: NOW });
        const base = { userId: 'user-a', account: 'schwab', type: 'distribution', amountCents: 10000, postedDate: '2026-12-14', effectiveDate: '2026-12-14', action: 'Reinvest Dividend', symbol: 'QQQI', source: 'schwab_csv' };
        await col('ledger_cash_flows').insertMany([
            { ...base, sourceRef: 'd1' },
            { ...base, sourceRef: 'future', postedDate: '2026-12-17' },
            { ...base, sourceRef: 'tax', type: 'other', amountCents: -3000, action: 'NRA Tax Adj' },
            { ...base, sourceRef: 'other-user', userId: 'user-b' },
            { ...base, sourceRef: 'other-portfolio', account: 'ibkr' },
        ]);
        await col('ledger_fills').insertOne(fill('2026-12-14', { qty: 1.4, amountCents: -7000, reinvestment: true }));
        const g = await getOrderGuide('QQQI');
        expect(g).toMatchObject({ reinvestmentMode: 'dca', filled: false, placed: false, importState: { state: 'ok', days: 0 } });
        expect(g.activity?.buys).toEqual([]);
        expect(g.activity?.reinvestments).toEqual([{ date: '2026-12-14', spent: 7000 }]);
        expect(g.activity?.dividendCredits?.map(c => c.amount).sort((a,b) => a-b)).toEqual([-3000, 10000]);
    });
    it('blocks the entire guide on a legacy booking conflict', async () => {
        await col('ledger_cash_flows').insertOne({ userId: 'user-a', account: 'schwab', type: 'other', action: 'Reinvest Shares', amountCents: -7000, sourceRef: 'legacy' });
        expect(await getOrderGuide('QQQI')).toMatchObject({ failed: true, reinvestmentConflict: true });
    });
});

describe('ETF rollover opening balance', () => {
    it('attributes late postings once and excludes future cash with or without rollover', async () => {
        const flow = (sourceRef: string, effectiveDate: string, postedDate: string) => ({
            userId: 'user-a', account: 'schwab', type: 'deposit', sourceRef, amountCents: 2500, effectiveDate, postedDate,
        });
        await col('ledger_cash_flows').insertMany([
            flow('late', '2026-11-30', '2026-12-01'),
            flow('not-posted', '2026-12-09', '2026-12-18'),
            flow('not-effective', '2026-12-19', '2026-12-12'),
        ]);
        const expected = { cashCents: 2500, prefill: { source: 'deposit', dates: ['2026-12-01'], amount: '25.00' } };
        expect(await getOrderGuide('QQQI')).toMatchObject(expected);
        await col('portfolios').updateOne({ userId: 'user-a', id: 'schwab' }, { $set: { rolloverMode: 'all' } });
        expect(await getOrderGuide('QQQI')).toMatchObject({ ...expected, opening: { principal: 0, dividends: 0, other: 0 } });
    });

    it('uses booked historical cash, splits principal from income, and ignores unrelated accounts and early deposits', async () => {
        await getOrderGuide('QQQI');
        await col('portfolios').updateOne({ userId: 'user-a', id: 'schwab' }, { $set: { rolloverMode: 'all', cashReserveCents: 200 } });
        const flow = (sourceRef: string, amountCents: number, extra: Record<string, unknown> = {}) => ({
            userId: 'user-a', account: 'schwab', type: 'deposit', effectiveDate: '2026-11-12', postedDate: '2026-11-12',
            amountCents, sourceRef, ...extra,
        });
        await col('ledger_cash_flows').insertMany([
            flow('deposit', 20000), flow('withdrawal', -1000),
            flow('income', 800, { type: 'distribution' }),
            flow('tax', -80, { type: 'other', action: 'NRA Tax Adj', symbol: 'QQQI' }),
            flow('fee', -20, { type: 'other' }),
            flow('early', 50000, { effectiveDate: '2026-12-03', postedDate: '2026-12-04' }),
            flow('future', 16000, { postedDate: '2026-12-23' }),
            flow('other-account', 50000, { account: 'ibkr' }), flow('other-user', 50000, { userId: 'user-b' }),
        ]);
        await col('ledger_fills').insertMany([
            fill('2026-11-13', { qty: 3.6, amountCents: -18000 }), fill('2026-11-18', { qty: 0.1, amountCents: -500, reinvestment: true }),
            fill('2026-11-19', { qty: -1, amountCents: 5000 }), fill('2026-12-09', { qty: 2.4, amountCents: -12000 }),
        ]);
        const guide = await getOrderGuide('QQQI');
        expect(guide).toMatchObject({ rolloverMode: 'all', cashReserveCents: 200, cashCents: 44200,
            opening: { start: '2026-12-09', principal: 980, dividends: 220, other: 5000 } });
        expect((await getOrderGuide('SCHD')).opening).toEqual(guide.opening);
        expect(await col('ledger_cash_flows').countDocuments()).toBe(9);
    });
});

describe('order terms remain pinned through reconciliation', () => {
    const date = '2026-12-14';
    const account = 'schwab';
    const ticket = [
        { duration: 'Day' as const, hundredths: 200, limit: 5100, reserved: 10200 },
        { duration: 'GTC' as const, hundredths: 100, limit: 5000, reserved: 5000 },
    ];
    it('G6 B4: refuses to mark a ticket while cash is unknown, then stores the frozen budget and attestation', async () => {
        vi.setSystemTime(new Date('2026-12-14T12:30:00Z'));
        const unknown = await getOrderGuide('QQQI');
        expect(unknown.cashCents).toBeNull();
        expect(await markOrderPlaced(date, 'QQQI', { account, ticket, version: unknown.version!, carry: 0, ladder: true })).toEqual({ ok: false });
        await col('order_settings').insertOne({ userId: 'user-a', settings: { month: { '2026-12': '2000' } } });
        await col('ledger_cash_flows').insertOne({ userId: 'user-a', account, type: 'deposit', amountCents: 40000,
            postedDate: '2026-12-08', effectiveDate: '2026-12-08', action: 'Deposit', sourceRef: 'd1', source: 'schwab_csv' });
        const known = await getOrderGuide('QQQI');
        expect(await markOrderPlaced(date, 'QQQI', { account, ticket, version: known.version!, carry: 0, ladder: true,
            budgetCents: 26500, actionAttested: { source: 'Schwab quote page' } })).toEqual({ ok: true });
        const stored = (await getOrderGuide('QQQI')).tickets?.find(t => t.date === date);
        expect(stored).toMatchObject({ budgetCents: 26500, actionAttested: { source: 'Schwab quote page' } });
    });
    it('rejects overfilled dollar orders on the server without releasing funds or rewriting debits', async () => {
        vi.setSystemTime(new Date('2026-12-14T12:30:00Z'));
        await col('ledger_cash_flows').insertOne({ userId: 'user-a', account, type: 'deposit', amountCents: 40000,
            postedDate: '2026-12-08', effectiveDate: '2026-12-08', action: 'Deposit', sourceRef: 'd1', source: 'schwab_csv' });
        const before = await getOrderGuide('QQQI');
        const terms = [{ ...ticket[0], hundredths: null, reserved: 10000 }];
        expect(await markOrderPlaced(date, 'QQQI', { account, ticket: terms, version: before.version!, carry: 0, ladder: false, budgetCents: 10000, actionAttested: { source: 'Schwab quote page' } })).toEqual({ ok: true });
        const rows = await col('ledger_fills').insertMany([
            fill(date, { qty: 1.5, feesCents: 10, amountCents: -7510, sourceRef: 'a' }),
            fill(date, { qty: 1, amountCents: -5000, sourceRef: 'b' }),
            fill(date, { qty: 0.5, feesCents: 5, amountCents: -2505, sourceRef: 'c' }),
        ]);
        const [a, b, c] = Object.values(rows.insertedIds).map(String);
        const fresh = await getOrderGuide('QQQI');
        const edit = { account, date, index: 0, version: fresh.version!, state: 'open' as const, fills: [a, b] };
        expect(await reconcileOrderLeg(edit)).toBe(false);
        expect((await getOrderGuide('QQQI')).reservations?.[date]).toBe(10000);
        expect(await reconcileOrderLeg({ ...edit, fills: [a] })).toBe(true);
        const partial = await getOrderGuide('QQQI');
        expect(partial.reservations?.[date]).toBe(2500);
        expect(await reconcileOrderLeg({ ...edit, version: partial.version!, fills: [a, c] })).toBe(true);
        const done = await getOrderGuide('QQQI');
        expect(done.reservations?.[date]).toBe(0);
        expect(done.cashCents).toBe(24985);
        expect(done.cashCents).toBe(fresh.cashCents);
    });
    it('enforces owner, ledger version, original limit and unique links on partial fills and cancellations', async () => {
        vi.setSystemTime(new Date('2026-12-14T12:30:00Z'));
        await col('ledger_cash_flows').insertOne({ userId: 'user-a', account, type: 'deposit', amountCents: 40000,
            postedDate: '2026-12-08', effectiveDate: '2026-12-08', action: 'Deposit', sourceRef: 'd1', source: 'schwab_csv' });
        const before = await getOrderGuide('QQQI');
        expect(before).toMatchObject({ buyDate: date, next: date, cashCents: 40000 });
        const initial = { account, ticket, version: before.version!, carry: 0, ladder: true, budgetCents: 15200, actionAttested: { source: 'Schwab quote page' } };
        expect(await markOrderPlaced(date, 'QQQI', { ...initial, version: -1 })).toEqual({ ok: false });
        expect(await markOrderPlaced(date, 'QQQI', { ...initial, account: 'ibkr' })).toEqual({ ok: false });
        expect(await markOrderPlaced(date, 'QQQI', initial)).toEqual({ ok: true });
        expect(await markOrderPlaced(date, 'QQQI', initial)).toEqual({ ok: false });
        const foreign = await col('ledger_fills').insertOne(fill(date, { userId: 'user-b', qty: 1, amountCents: -5000 }));
        const posted = await col('ledger_fills').insertOne(fill(date, { qty: 1, amountCents: -5000 }));
        const fresh = await getOrderGuide('QQQI');
        expect(fresh.reservations?.[date]).toBe(15200);
        expect(fresh.executions).toHaveLength(1);
        const edit = { account, date, index: 0, version: fresh.version!, state: 'open' as const, fills: [String(posted.insertedId)] };
        expect(await reconcileOrderLeg({ ...edit, fills: [String(foreign.insertedId)] })).toBe(false);
        expect(await reconcileOrderLeg({ ...edit, fills: [...edit.fills, ...edit.fills] })).toBe(false);
        expect(await reconcileOrderLeg({ ...edit, account: 'ibkr' })).toBe(false);
        expect(await reconcileOrderLeg(edit)).toBe(true);
        const partial = await getOrderGuide('QQQI');
        expect(partial.reservations?.[date]).toBe(10100);
        expect(await reconcileOrderLeg({ ...edit, state: 'cancelled' })).toBe(false);
        expect(await reconcileOrderLeg({ ...edit, version: partial.version!, index: 1 })).toBe(false);
        expect(await reconcileOrderLeg({ ...edit, version: partial.version!, state: 'cancelled' })).toBe(true);
        const updated = await getOrderGuide('QQQI');
        expect(updated.tickets?.[0].legs[0]).toMatchObject({ limit: 5100, hundredths: 200, state: 'cancelled' });
        expect(updated.reservations?.[date]).toBe(5000);
        expect(updated.cashCents).toBe(35000);
        expect(await col('ledger_fills').countDocuments()).toBe(2);
        await col('ledger_fills').deleteOne({ _id: posted.insertedId });
        expect((await getOrderGuide('QQQI')).reservations?.[date]).toBe(15200);
    });
});
