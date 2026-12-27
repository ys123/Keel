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
import { gapsFromBars, markupFromGaps } from '@/lib/order-calc';
import { isRegularHours } from '@/lib/order-live';
import { missedBuys, qualityRows } from '@/lib/review/fill-quality';
import { maeAt, stat } from '@/lib/ledger/entry-audit';
import { valueHistory } from '@/lib/ledger/dashboard';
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
    expect(review.years[0].depositsCents).toBe(2000);
    expect(review.sinceOpen.all?.xirr).toBeCloseTo(0);
    expect(annualReview({ entries: [{ ...rows[0], price: 0 }, rows[1]], close: () => 20, today: '2026-12-10' }).sinceOpen.all?.xirr).toBeNull();
});


const bar = (date: string, price = 100, splitFactor = 1) => ({ date, open: price, high: price, low: price, close: price, splitFactor });
const trade = { id: 'a', symbol: 'AAA', qty: 50, price: 100.501, account: 'schwab', date: '2026-12-21' };

it('sub-cent prices above the limit do not count towards limit savings', () => {
    const [r] = qualityRows([trade], { AAA: [bar('2026-12-18'), bar(trade.date)] }, new Map(), () => 'etf');
    expect(r.limit).toBe(10050);
    expect(r.withinLimit).toBe(false);
    expect(r.savingsCents).toBeNull();
});

it('a reverse split alone cannot change the opening gap percentile', () => {
    const bars = Array.from({ length: 21 }, (_, i) => bar(String(i), i >= 10 ? 1000 : 100, i === 10 ? .1 : 1));
    bars[3].open = 101.3;
    expect(markupFromGaps(gapsFromBars(bars))).toBe(.003);
});

it('the split-day comparison uses the same units as that day’s fill', () => {
    const [r] = qualityRows([{ ...trade, price: 50.26 }], { AAA: [bar('2026-12-18'), bar(trade.date, 50, 2)] }, new Map(), () => 'etf');
    expect(r.limit).toBe(5025);
    expect(r.withinLimit).toBe(false);
});

it('an unmerged boundary week cannot credit one fill to two planned buys', () => {
    const rows = missedBuys({ dates: ['2027-02-08', '2027-02-09'], weekEnd: () => '2027-02-12', fills: [{ ...trade, date: '2027-02-09' }],
        barsBySymbol: { AAA: [bar('2027-02-05')] }, plannedSymbol: () => 'AAA', plannedAmount: () => 50000 });
    expect(rows.map(r => r.date)).toEqual(['2027-02-08']);
});

it('the order quote fallback respects the chart’s shortened trading session', () => {
    expect(isRegularHours(779, true, '2026-12-24')).toBe(true);
    expect(isRegularHours(780, true, '2026-12-24')).toBe(false);
    expect(isRegularHours(780, true, '2026-12-23')).toBe(true);
});

it('a decimal half-cent close rounds the same way in valuation, history and annual review', () => {
    const date = '2026-12-04';
    const entry = { date, effectiveDate: date, postedDate: date, account: 'p', action: 'BUY', amountCents: -100, qty: 1, symbol: 'AAA', price: 1, kind: 'fill' as const };
    expect(valueLedger([entry], { AAA: 1.005 }).totals.accountValueCents).toBe(1);
    expect(valueAt([entry], date, () => 1.005)).toBe(1);
    expect(valueHistory([entry], { AAA: [{ date, close: 1.005 }] }, [date])[0].valueCents).toBe(1);
});

it('a forward split must not create a 51% entry or boundary-week drawdown', () => {
    const bars = [bar('2026-12-04'), { ...bar('2026-12-07', 50, 2), low: 49 }];
    expect(maeAt(bars, 0, 1, 100)).toBeCloseTo(-.02, 10);
});

it('constant entry differences cannot provide a t statistic', () => {
    expect(stat(Array(26).fill(-.01))?.t).toBeNull();
});

it('the cost of a miss compares the replacement fill in the original share units', () => {
    const rows = missedBuys({ dates: ['2026-12-07'], weekEnd: () => '2026-12-11', fills: [{ ...trade, date: '2026-12-14', price: 50.25 }],
        barsBySymbol: { AAA: [bar('2026-12-04'), bar('2026-12-07'), bar('2026-12-14', 50.25, 2)] },
        plannedSymbol: () => 'AAA', plannedAmount: () => 10050 });
    expect(rows[0].costCents).toBe(0);
});
