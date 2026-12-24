import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'user-a', requireUserIdForRead: async () => 'user-a' }));

import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { connectToDatabase } from '@/database/mongoose';
import { marketDailyBarModel } from '@/database/models/market-daily-bar.model';
import { getLedger } from '@/lib/actions/ledger.actions';
import { writeImport, writeStatement } from '@/lib/ledger/store';
import type { CashFlowRow, FillRow } from '@/lib/ledger/types';

beforeAll(startMemoryDb, 120_000);
afterAll(stopMemoryDb);
beforeEach(clearMemoryDb);

const buy = (date: string, qty: number, amountCents: number, ref: string): FillRow => ({
    kind: 'fill', account: 'ibkr', postedDate: date, effectiveDate: date, symbol: 'VOO', qty, price: -amountCents / 100 / qty, feesCents: 0,
    amountCents, action: 'BUY', description: '', sourceRef: ref, source: 'ibkr_flex',
});
const dep = (date: string, amountCents: number, ref: string): CashFlowRow => ({
    kind: 'cash_flow', account: 'ibkr', postedDate: date, effectiveDate: date, type: 'deposit', symbol: '', amountCents, action: 'Deposit', description: '', sourceRef: ref, source: 'ibkr_flex',
});

describe('three syncs, three reconciliations (B137) and the period-end price check (B136)', () => {
    it('lists each statement with shares and cash difference; flags a price 0.2% off the stored close', async () => {
        const syncs = [
            { asOf: '2026-10-30', rows: [dep('2026-10-01', 100_000, 'd1'), buy('2026-10-02', 1, -50_000, 't1')], positions: { VOO: 1 }, cashCents: 50_000 },
            { asOf: '2026-11-30', rows: [dep('2026-11-02', 100_000, 'd2'), buy('2026-11-03', 1, -50_100, 't2')], positions: { VOO: 2 }, cashCents: 99_900 - 300 },
            { asOf: '2026-12-08', rows: [buy('2026-12-02', 1, -50_200, 't3')], positions: { VOO: 2 }, cashCents: 49_700, marks: { VOO: 501.002 } },
        ];
        for (const s of syncs) {
            await writeImport('user-a', { account: 'ibkr', source: 'ibkr_flex', fileName: 'Flex', text: '', rows: s.rows, warnings: [] });
            await writeStatement('user-a', 'ibkr', 'ibkr_flex', { asOf: s.asOf, positions: s.positions, cashCents: s.cashCents, marks: s.marks });
        }
        const db = await connectToDatabase();
        await marketDailyBarModel(db).create({ symbol: 'VOO', date: '2026-12-08', open: 500, high: 501, low: 499, close: 500, adjClose: 500, divCash: 0, splitFactor: 1, source: 'tiingo', fetchedAt: new Date() });

        const v = await getLedger('ibkr');
        expect(v.history.map((h) => [h.asOf, h.sharesOk, h.cashDiffCents])).toEqual([
            ['2026-12-08', false, 0],
            ['2026-11-30', true, 300],
            ['2026-10-30', true, 0],
        ]);
        expect(v.reconcile?.ok).toBe(false);
        expect(v.markGaps.map((g) => [g.symbol, g.mark, g.close, +g.diffPct.toFixed(4)])).toEqual([['VOO', 501.002, 500, 0.2004]]);
        // Import success is not reconciliation: a mismatching statement never counts.
        expect(v.reconciledThisMonth).toBe(false);
    });

    it('nothing imported and no statement: "not reconciled this month"', async () => {
        const v = await getLedger('schwab');
        expect(v.history).toEqual([]);
        expect(v.reconciledThisMonth).toBe(false);
    });
});
