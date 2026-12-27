import { describe, expect, it, vi } from 'vitest';
import { valueHistory } from '@/lib/ledger/dashboard';
import { valueLedger, type ValueEntry } from '@/lib/ledger/value';

// profile-tab-data pulls server actions in; only the pure summaryOf is under test here
vi.mock('@/lib/better-auth/auth', () => ({ auth: {} }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));

const dep = (date: string, cents: number): ValueEntry => ({ kind: 'cash_flow', postedDate: date, effectiveDate: date, amountCents: cents, action: 'Deposit', type: 'deposit' });
const fill = (date: string, symbol: string, qty: number, cents: number): ValueEntry => ({ kind: 'fill', postedDate: date, effectiveDate: date, amountCents: cents, action: qty > 0 ? 'Buy' : 'Sell', symbol, qty });

describe('batch 12 review: value line', () => {
    it('a buy before the first stored close is valued at its fill price, not as a fall in value', () => {
        const closes = { NEW: [{ date: '2026-11-04', close: 11 }], OLD: [{ date: '2026-11-02', close: 1 }, { date: '2026-11-03', close: 1 }, { date: '2026-11-04', close: 1 }] };
        const h = valueHistory([dep('2026-11-02', 100_000), fill('2026-11-02', 'NEW', 10, -10_000)], closes, ['2026-11-02', '2026-11-03', '2026-11-04']);
        expect(h.map((p) => p.valueCents)).toEqual([100_000, 100_000, 90_000 + 11_000]);
    });

    it('an incomplete opening position stays signed on the chart and in the ledger', () => {
        const closes = { X: [{ date: '2026-11-02', close: 10 }, { date: '2026-11-03', close: 10 }] };
        const entries = [dep('2026-11-02', 10_000), fill('2026-11-02', 'X', 5, -5_000), fill('2026-11-03', 'X', -8, 5_000)];
        const h = valueHistory(entries, closes, ['2026-11-02', '2026-11-03']);
        const ledger = valueLedger(entries, { X: 10 });
        expect(ledger.positions[0].qty).toBe(-3);
        expect(h[1].valueCents).toBe(7_000); // 10,000 cash less the outstanding 3 shares
        expect(h[1].valueCents).toBe(ledger.totals.accountValueCents);
    });
});

describe('batch 12 review: Profile broker tab reads each ledger once', () => {
    it('summaryOf picks the CSV ETF Portfolio like getLedgerSummary', async () => {
        const { summaryOf } = await import('@/lib/profile-tab-data');
        const v = (account: string, source: string, role: string, extra: object = {}) => ({ account, portfolio: { source, role }, lastImport: null, reconcile: null, statement: null, ...extra }) as never;
        expect(summaryOf([])).toEqual({ lastImportAt: null, reconciled: null, lastReconciledAsOf: null });
        const s = summaryOf([
            v('ib', 'ibkr_flex', 'stock'),
            v('sc', 'schwab_csv', 'etf', { lastImport: { at: '2026-12-01T00:00:00.000Z' }, reconcile: { ok: true }, statement: { asOf: '2026-11-30' } }),
        ]);
        expect(s).toEqual({ lastImportAt: '2026-12-01T00:00:00.000Z', reconciled: true, lastReconciledAsOf: '2026-11-30', account: 'sc' });
        expect(summaryOf([v('ib', 'ibkr_flex', 'stock')]).account).toBe('ib');
    });
});
