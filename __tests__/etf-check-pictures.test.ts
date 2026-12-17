import { describe, expect, it } from 'vitest';
import { distributionMonths, etfPreCheck, underwaterOf, underwaterRows } from '@/lib/etf-check';

// Backlog 2026-12-16 item 1: the pre-add check as pictures. The lines behind them.
describe('ETF pre-check pictures', () => {
    it('under water = fall from the running high, 0 at a new high', () => {
        const uw = underwaterOf([{ date: 'a', value: 100 }, { date: 'b', value: 80 }, { date: 'c', value: 120 }, { date: 'd', value: 90 }]);
        expect(uw.map((p) => Math.round(p.dd * 100) / 100)).toEqual([0, -20, 0, -25]);
    });

    it('the reference is drawn from the new ETF’s first day, its high reset there', () => {
        const own = [{ date: '2026-01-02', value: 10 }, { date: '2026-01-03', value: 9 }];
        const ref = [{ date: '2025-12-31', value: 200 }, { date: '2026-01-02', value: 100 }, { date: '2026-01-03', value: 50 }];
        const rows = underwaterRows(own, ref);
        expect(rows).toEqual([{ date: '2026-01-02', dd: 0, ref: 0 }, { date: '2026-01-03', dd: expect.closeTo(-10, 6), ref: -50 }]);
        expect(underwaterRows(own, null)[1].ref).toBeNull();
    });

    it('thins to the cap and keeps the deepest point and the last day', () => {
        const line = Array.from({ length: 2600 }, (_, i) => ({ date: `d${String(i).padStart(5, '0')}`, value: i === 1234 ? 50 : 100 }));
        const rows = underwaterRows(line, null, 260);
        expect(rows.length).toBeLessThanOrEqual(261);
        expect(Math.min(...rows.map((r) => r.dd))).toBeCloseTo(-50, 6);
        expect(rows.at(-1)!.date).toBe('d02599');
    });

    it('24 months of distributions, oldest first, empty months 0', () => {
        const m = distributionMonths([{ date: '2026-12-01', divCash: 0.5 }, { date: '2026-12-20', divCash: 0.25 }, { date: '2024-12-31', divCash: 9 }, { date: '2025-01-05', divCash: 0.1 }], '2026-12-16');
        expect(m).toHaveLength(24);
        expect(m[0]).toEqual({ month: '2025-01', amount: 0.1 });
        expect(m[23]).toEqual({ month: '2026-12', amount: 0.75 });
        expect(m.slice(1, 23).every((x) => x.amount === 0)).toBe(true);
    });

    it('an ETF without holdings (VGLT) still gets drawdown, distributions and cost', () => {
        const bars = Array.from({ length: 40 }, (_, i) => ({ date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`, open: 60, high: 61, low: 59, close: 60 - (i % 5), divCash: i === 10 ? 0.2 : 0, splitFactor: 1 }))
            .sort((a, b) => a.date.localeCompare(b.date)).filter((b, i, l) => i === 0 || l[i - 1].date !== b.date);
        const c = etfPreCheck({ symbol: 'VGLT', bars, withholding: 0.3, holdings: null, basket: { QQQI: [{ key: 'AAPL', symbol: 'AAPL', name: 'Apple', weight: 9 }] }, reference: null, expenseRatio: 0.04, netAssets: 1.2e10 });
        expect(c.overlap).toBeNull();
        expect(c.underwater!.length).toBeGreaterThan(1);
        expect(c.distMonths).toHaveLength(24);
        expect(c.expenseRatio).toBe(0.04);
    });
});
