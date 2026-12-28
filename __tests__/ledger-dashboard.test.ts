import { describe, expect, it } from 'vitest';
import {
    dividendsByMonth, flowsByMonth, lastMonths, qualitySummary, reconcileCells, sumHistories, thin, thisMonth, tradingDates, valueHistory,
} from '@/lib/ledger/dashboard';
import type { ValueEntry } from '@/lib/ledger/value';

const dep = (date: string, cents: number): ValueEntry => ({ kind: 'cash_flow', postedDate: date, effectiveDate: date, amountCents: cents, action: 'Deposit', type: 'deposit' });
const buy = (date: string, symbol: string, qty: number, cents: number): ValueEntry => ({ kind: 'fill', postedDate: date, effectiveDate: date, amountCents: -cents, action: 'Buy', symbol, qty });
const div = (date: string, symbol: string, cents: number): ValueEntry => ({ kind: 'cash_flow', postedDate: date, effectiveDate: date, amountCents: cents, action: 'Qualified Dividend', symbol, type: 'distribution' });
const nra = (date: string, symbol: string, cents: number): ValueEntry => ({ kind: 'cash_flow', postedDate: date, effectiveDate: date, amountCents: cents, action: 'NRA Tax Adj', symbol, type: 'other' });

describe('ledger dashboard (backlog 2026-12-16, mockup v3)', () => {
    const closes = {
        QQQI: [{ date: '2026-11-02', close: 50 }, { date: '2026-11-03', close: 51 }, { date: '2026-11-05', close: 49 }, { date: '2026-12-01', close: 52 }],
    };
    const entries = [dep('2026-11-02', 100_000), buy('2026-11-02', 'QQQI', 10, 50_000), dep('2026-12-01', 20_000)];

    it('value = cash + shares × close (carried over a missing day); money in = net deposits so far', () => {
        const dates = [...tradingDates(closes), '2026-11-04'].sort();
        const h = valueHistory(entries, closes, dates);
        expect(h.map((p) => p.date)).toEqual(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-12-01']);
        expect(h[0]).toEqual({ date: '2026-11-02', valueCents: 50_000 + 50_000, investedCents: 100_000 });
        expect(h[2].valueCents).toBe(50_000 + 51_000); // 11-04 has no close: 11-03's carried
        expect(h[4]).toEqual({ date: '2026-12-01', valueCents: 70_000 + 52_000, investedCents: 120_000 });
    });

    it('starts at the first entry; nothing before it', () => {
        expect(valueHistory([dep('2026-11-05', 1)], closes, tradingDates(closes)).map((p) => p.date)).toEqual(['2026-11-05', '2026-12-01']);
        expect(valueHistory([], closes, tradingDates(closes))).toEqual([]);
    });

    it('this month = value change minus money put in this month', () => {
        const h = valueHistory(entries, closes, tradingDates(closes));
        // 11-05: 50,000 + 49,000; 12-01: 70,000 + 52,000; money in +20,000 → +3,000
        expect(thisMonth(h, '2026-12-17')).toBe(3_000);
        expect(thisMonth(h, '2027-01-04')).toBeNull();
    });

    it('sums Portfolios on shared dates, each carried forward', () => {
        const a = [{ date: '2026-11-02', valueCents: 1, investedCents: 1 }, { date: '2026-11-04', valueCents: 3, investedCents: 1 }];
        const b = [{ date: '2026-11-03', valueCents: 10, investedCents: 10 }];
        expect(sumHistories([a, b])).toEqual([
            { date: '2026-11-02', valueCents: 1, investedCents: 1 },
            { date: '2026-11-03', valueCents: 11, investedCents: 11 },
            { date: '2026-11-04', valueCents: 13, investedCents: 11 },
        ]);
    });

    it('six months ending this month; flows up/down; dividends net of withholding', () => {
        const months = lastMonths('2026-12-17');
        expect(months).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
        expect(lastMonths('2027-02-01', 3)).toEqual(['2026-12', '2027-01', '2027-02']);
        const f = flowsByMonth(entries, months);
        expect(f[4]).toEqual({ month: '2026-11', depositCents: 100_000, buyCents: 50_000 });
        expect(f[5]).toEqual({ month: '2026-12', depositCents: 20_000, buyCents: 0 });
        const d = dividendsByMonth([div('2026-11-28', 'QQQI', 1_000), nra('2026-11-28', 'QQQI', -300), div('2026-05-01', 'QQQI', 9)], months);
        expect(d.find((x) => x.month === '2026-11')!.netCents).toBe(700);
        expect(d.reduce((s, x) => s + x.netCents, 0)).toBe(700);
    });

    it('reconcile cells: the latest that month decides; a cent of difference is flagged', () => {
        const cells = reconcileCells([
            { asOf: '2026-11-03', sharesOk: false, cashDiffCents: 0 },
            { asOf: '2026-11-28', sharesOk: true, cashDiffCents: 1 },
            { asOf: '2026-10-31', sharesOk: true, cashDiffCents: 500 },
        ], ['2026-10', '2026-11', '2026-12']);
        expect(cells.map((c) => c.state)).toEqual(['bad', 'bad', 'none']);
    });

    it('fill quality: within limit by kind since the cut, mean vs open, savings', () => {
        const rows = [
            { account: 'a', symbol: 'SPCX', date: '2026-12-01', withinLimit: true, vsOpenPct: -0.5, savingsCents: 100 },
            { account: 'a', symbol: 'SPCX', date: '2026-12-02', withinLimit: false, vsOpenPct: 0.3, savingsCents: null },
            { account: 'b', symbol: 'QQQI', date: '2026-12-03', withinLimit: true, vsOpenPct: -0.1, savingsCents: 20 },
            { account: 'b', symbol: 'QQQI', date: '2026-12-04', withinLimit: null, vsOpenPct: null, savingsCents: null },
            { account: 'b', symbol: 'QQQI', date: '2026-01-01', withinLimit: true, vsOpenPct: -9, savingsCents: 999 },
        ];
        const q = qualitySummary(rows, '2026-07-01', (s) => s === 'SPCX');
        expect(q.stock).toEqual({ within: 1, counted: 2 });
        expect(q.etf).toEqual({ within: 1, counted: 1 });
        expect(q.vsOpenPct).toBeCloseTo(-0.1, 10);
        expect(q.savingsCents).toBe(120);
    });

    it('thin keeps first and last', () => {
        const xs = Array.from({ length: 100 }, (_, i) => i);
        const t = thin(xs, 10);
        expect(t).toHaveLength(10);
        expect(t[0]).toBe(0);
        expect(t.at(-1)).toBe(99);
        expect(thin([1, 2], 10)).toEqual([1, 2]);
    });
});
