import { buyDates, shiftMonth } from '@/lib/nyse-calendar';
import { cycleOf, reviewCycles } from '@/lib/review/cycle';
import { it, expect } from 'vitest';
import { boundaryOf } from '@/lib/boundary';
import { orderBudget } from '@/lib/order-budget';
import { xirr } from '@/lib/review/xirr';
import { valueLedger } from '@/lib/ledger/value';
import { deriveHoldings } from '@/lib/ledger/derive';
import { investedCost } from '@/lib/stock-plan';
import { annualReview, periodFlows, valueAt } from '@/lib/review/annual';
const closed = new Set<string>();
it('no annualized rate can be inferred from zero elapsed time', () => {
    const value = xirr([{ date: '2026-12-22', cents: -10000 }, { date: '2026-12-22', cents: 10000 }]);
    expect(value).toBeNull();
});

it('same-week merge must respect new D1 dividend reservation', () => {
    let count = 0;
    for (let i = 0; i < 36; i++) {
        const [y, m] = shiftMonth(2026, 12, i), ds = buyDates(y, m), b = boundaryOf(ds.at(-1)!, closed, []);
        if (!b || b.last !== ds.at(-1))
            continue;
        for (const mode of ['off', 'principal', 'all'] as const) {
            const ledger: Parameters<typeof orderBudget>[0]['ledger'] = { cashCents: 10000, opening: { start: b.d1, principal: 8000, dividends: 0, other: 0 }, rolloverMode: mode, cashReserveCents: 0, importState: { state: 'ok', days: 0 }, reinvestmentMode: 'drip', activity: { from: ds[0], asOf: b.d1, buys: ds.slice(0, -1).map(date => ({ date, symbol: 'QQQI', spent: 10000 })), placed: [], dividendCredits: [{ date: b.d1, amount: 2000 }] } };
            const inp: Parameters<typeof orderBudget>[0] = { cycle: { ...b.d1Cycle, next: b.d1 }, closed, funding: [], choices: { [b.last]: 'merge' }, monthly: (k: string) => k === b.lastCycle.key ? ds.length * 10000 : 40000, cap: 1000, ladder: false, ledger, override: () => null };
            const r = orderBudget(inp);
            count++;
            expect(r.amount).toBe(8000);
            expect(r.dividendReserve).toBe(2000);
        }
    }
    expect(count).toBeGreaterThan(0);
});

it('same-day sales and buys must have one remaining cost across the stock card and the ledger', () => {
    const f = [{ date: '2026-12-21', qty: 1, amountCents: -10000 }, { date: '2026-12-22', qty: -1, amountCents: 11000 }, { date: '2026-12-22', qty: 1, amountCents: -15000 }];
    const book = valueLedger(f.map(e => ({ ...e, kind: 'fill' as const, action: e.qty > 0 ? 'BUY' : 'SELL', effectiveDate: e.date, postedDate: e.date, symbol: 'XYZ' })), { XYZ: 150 });
    const a = investedCost(f), b = investedCost([f[0], f[2], f[1]]);
    expect(a).toBe(book.totals.costCents);
    expect(a).toBe(b);
});

it('buys in a funding change gap cannot disappear from review', () => {
    const s = { closed, funding: [{ from: '2027-01', day: 20 }] };
    const d = '2027-01-13', c = cycleOf(d, s);
    const rows = reviewCycles([{ date: d, account: 'schwab', symbol: 'AAA', qty: 1, amountCents: -2500, feesCents: 0 }], {}, s, '2027-02-04');
    expect(c.d1 <= d && d < c.next).toBe(true);
    expect(rows.reduce((n, x) => n + x.buys, 0)).toBe(1);
});

it('first-day deposit with no other cash flows does not imply a 10 percent annual return', () => {
    const p = annualReview({ entries: [{ date: '2026-12-22', account: 'schwab', kind: 'cash_flow', amountCents: 10000, type: 'deposit' }], today: '2026-12-23', close: () => null });
    expect(p.sinceOpen.all?.xirr).toBeNull();
});

it('sum of tiny fills and statement quantity must use the same precision', () => {
    const f = Array.from({ length: 10 }, (_, i) => ({ kind: 'fill' as const, account: 'schwab', date: '2026-12-22', effectiveDate: '2026-12-22', postedDate: '2026-12-22', symbol: 'AAA', qty: .01234549, amountCents: -1235, action: 'Buy', sourceRef: String(i) }));
    const h = deriveHoldings(f), v = valueLedger(f, { AAA: 2000 }), a = valueAt(f, '2026-12-22', () => 2000);
    expect(h.positions.AAA).toBe(.123455);
    expect(a).toBe(v.totals.accountValueCents);
});

it('in-kind transfers change external capital without creating a sale or spending cash', () => {
    const entry = { account: 'plan', symbol: 'XYZ', kind: 'fill' as const, action: 'TRANSFER ACATS', amountCents: 0, price: 20 };
    const rows = [{ ...entry, date: '2026-12-01', qty: 2 }, { ...entry, date: '2026-12-07', qty: -1 }];
    const review = annualReview({ entries: rows, close: () => 20, today: '2026-12-10' });
    expect(periodFlows(rows, null, '2026-12-09', null, 2000).map(f => f.cents)).toEqual([-4000, 2000, 2000]);
    expect(review.years[0].sells).toEqual([]);
    expect(review.sinceOpen.all?.xirr).toBeCloseTo(0);
    expect(annualReview({ entries: [{ ...rows[0], price: 0 }, rows[1]], close: () => 20, today: '2026-12-10' }).sinceOpen.all?.xirr).toBeNull();
});
