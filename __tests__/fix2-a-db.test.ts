import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/better-auth/auth', () => ({
    requireUserId: async () => 'user-a',
    requireUserIdForRead: async () => 'user-a',
}));
// The server-side corporate-action recheck reads the same reference the card
// shows; tests drive its three states (verified / unknown / no feed).
const refState = vi.hoisted(() => ({ current: null as null | { adjustmentUnknown?: boolean } }));
vi.mock('@/lib/market/reference', () => ({
    getReference: async (symbol: string) => refState.current && ({
        symbol, date: '2026-12-11', closeCents: 5000, markup: 0.005, gaps: 500, window: 500,
        source: 'tiingo', freshness: { stale: false, lastDate: '2026-12-11' }, ...refState.current,
    }),
}));

import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { ensurePortfolios } from '@/lib/portfolio';
import { getOrderGuide, markOrderPlaced } from '@/lib/actions/order-settings.actions';

const col = (name: string) => mongoose.connection.db!.collection(name);
// Wednesday 2026-12-16 08:00 New York; this week's buy date is Mon 2026-12-14.
const WED = new Date('2026-12-16T13:00:00Z');
const MON = new Date('2026-12-14T13:00:00Z');

beforeAll(startMemoryDb, 120_000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    await clearMemoryDb();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(WED);
    refState.current = { adjustmentUnknown: true };
    await ensurePortfolios('user-a');
});
afterEach(() => vi.useRealTimers());

const deposit = (amountCents: number, source = 'schwab_csv', date = '2026-12-08') =>
    col('ledger_cash_flows').insertOne({ userId: 'user-a', account: 'schwab', type: 'deposit', amountCents,
        postedDate: date, effectiveDate: date, action: 'MoneyLink Transfer', description: '',
        sourceRef: `dep-${source}-${date}`, source });
const statement = (asOf: string, cashCents: number, positions: { symbol: string; qty: number }[] = []) =>
    col('ledger_statements').insertOne({ userId: 'user-a', account: 'schwab', source: 'manual', asOf, cashCents, positions, createdAt: WED });
const fill = (extra: Record<string, unknown>) => col('ledger_fills').insertOne({
    userId: 'user-a', account: 'schwab', symbol: 'QQQI', qty: 19, price: 50, feesCents: 0, amountCents: -9500,
    postedDate: '2026-12-14', effectiveDate: '2026-12-14', action: 'Buy', description: '', sourceRef: 'f1', source: 'schwab_csv', ...extra,
});

describe('B-1 a contradictory fill pauses with no statement baseline, any source', () => {
    it.each(['schwab_csv', 'ibkr_flex', 'manual'])('source=%s: deposit 1000, 19 shares netting 95, no statement', async (source) => {
        await deposit(100000);
        await fill({ source });
        const g = await getOrderGuide('QQQI');
        expect(g).toMatchObject({ failed: true, reconciliationConflict: true, contradictoryFill: true, cashCents: null });
        // Release path: a statement covering that day, cash and shares as booked.
        await statement('2026-12-15', 90500, [{ symbol: 'QQQI', qty: 19 }]);
        const released = await getOrderGuide('QQQI');
        expect(released.failed).toBeFalsy();
        expect(released.cashCents).toBe(90500);
    });
    it('an IBKR net with a small tax gap does not pause', async () => {
        await deposit(100000);
        await fill({ source: 'ibkr_flex', amountCents: -95500 });
        const g = await getOrderGuide('QQQI');
        expect(g.failed).toBeFalsy();
        expect(g.cashCents).toBe(4500);
    });
});

describe('B-10 manual cash evidence needs a recent reconciled statement', () => {
    it('a lone manual deposit is not cash evidence', async () => {
        await deposit(100000, 'manual');
        expect((await getOrderGuide('QQQI')).cashCents).toBeNull();
    });
    it('manual deposit plus a reconciled statement is evidence', async () => {
        await deposit(100000, 'manual');
        await statement('2026-12-11', 100000);
        expect((await getOrderGuide('QQQI')).cashCents).toBe(100000);
    });
    it('a reconciled statement older than 35 days expires as manual evidence', async () => {
        await deposit(100000, 'manual', '2026-10-20');
        await statement('2026-11-01', 100000);
        const g = await getOrderGuide('QQQI');
        expect(g.failed).toBeFalsy();
        expect(g.cashCents).toBeNull();
    });
    it('broker-imported rows remain evidence without a statement', async () => {
        await deposit(100000, 'schwab_csv');
        expect((await getOrderGuide('QQQI')).cashCents).toBe(100000);
    });
});

describe('B-8 no-ticket marking is only for recording an earlier placement', () => {
    it('on the buy day, no ticket cannot mark even with unknown cash bypassed', async () => {
        vi.setSystemTime(MON);
        expect(await markOrderPlaced('2026-12-14', 'QQQI', { carry: 0, ladder: false })).toEqual({ ok: false });
        expect((await getOrderGuide('QQQI')).placed).toBe(false);
        expect(await col('behavior_events').countDocuments()).toBe(0);
    });
    it('after the buy day, the no-ticket record of an earlier placement still works', async () => {
        expect(await markOrderPlaced('2026-12-14', 'QQQI', { carry: 0, ladder: false })).toEqual({ ok: true });
        expect((await getOrderGuide('QQQI')).placed).toBe(true);
    });
});

describe('B-7 ticket marking rechecks corporate actions and the frozen budget on the server', () => {
    const date = '2026-12-14';
    const ticket = [
        { duration: 'Day' as const, hundredths: 200, limit: 5100, reserved: 10200 },
        { duration: 'GTC' as const, hundredths: 100, limit: 5000, reserved: 5000 },
    ];
    const seed = async () => {
        vi.setSystemTime(MON);
        await col('order_settings').insertOne({ userId: 'user-a', settings: { month: { '2026-12': '1000' } } });
        await deposit(200000);
        return getOrderGuide('QQQI');
    };
    const mark = async (extra: Record<string, unknown>) => {
        const g = await getOrderGuide('QQQI');
        return markOrderPlaced(date, 'QQQI', { account: 'schwab', ticket, version: g.version!, carry: 0, ladder: true, ...extra });
    };
    it('unknown corporate action without attestation is refused', async () => {
        await seed();
        expect(await mark({ budgetCents: 20000 })).toEqual({ ok: false });
        expect(await col('behavior_events').countDocuments()).toBe(0);
    });
    it('an attestation with an empty source is refused', async () => {
        await seed();
        expect(await mark({ budgetCents: 20000, actionAttested: { source: '   ' } })).toEqual({ ok: false });
    });
    it('a self-reported budget far above the server recomputation is refused', async () => {
        await seed();
        expect(await mark({ budgetCents: 999999999, actionAttested: { source: 'Schwab quote page' } })).toEqual({ ok: false });
        expect(await mark({ budgetCents: 10000, actionAttested: { source: 'Schwab quote page' } })).toEqual({ ok: false }); // below reserved 15200
        expect(await mark({ actionAttested: { source: 'Schwab quote page' } })).toEqual({ ok: false }); // budget missing
        expect(await col('behavior_events').countDocuments()).toBe(0);
    });
    it('attested source plus a budget inside the recomputation is stored', async () => {
        await seed();
        expect(await mark({ budgetCents: 20000, actionAttested: { source: 'Schwab quote page' } })).toEqual({ ok: true });
        const stored = (await getOrderGuide('QQQI')).tickets?.find(t => t.date === date);
        expect(stored).toMatchObject({ budgetCents: 20000, actionAttested: { source: 'Schwab quote page' } });
    });
    it('a feed-verified corporate action needs no attestation', async () => {
        await seed();
        refState.current = {};
        expect(await mark({ budgetCents: 20000 })).toEqual({ ok: true });
    });
    it('no feed at all still needs the attestation (typed price proves nothing)', async () => {
        await seed();
        refState.current = null;
        expect(await mark({ budgetCents: 20000 })).toEqual({ ok: false });
        expect(await mark({ budgetCents: 20000, actionAttested: { source: 'Schwab quote page' } })).toEqual({ ok: true });
    });
    it('manual-only cash cannot mark a ticket until reconciled (B-10 server side)', async () => {
        vi.setSystemTime(MON);
        await col('order_settings').insertOne({ userId: 'user-a', settings: { month: { '2026-12': '1000' } } });
        await deposit(200000, 'manual');
        expect(await mark({ budgetCents: 20000, actionAttested: { source: 'Schwab quote page' } })).toEqual({ ok: false });
        await statement('2026-12-11', 200000);
        expect(await mark({ budgetCents: 20000, actionAttested: { source: 'Schwab quote page' } })).toEqual({ ok: true });
    });
});
