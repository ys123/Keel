import { expect, it } from 'vitest';
import { ledgerReplay, sumTotals, valueLedger, type ValueEntry } from '@/lib/ledger/value';
import { accountHistory, cachedHistory } from '@/lib/overview/account-history';
import { addDays } from '@/lib/nyse-calendar';
import { buildSeries } from '@/lib/chart/series';
import { curve } from '@/lib/overview/holding';

const start = '2021-01-04';
const sample = (i: number, price: number): ValueEntry => {
    const date = addDays(start, i * 3);
    const base = { symbol: 'ABC', postedDate: date, effectiveDate: date };
    if (i % 9 === 2) return { ...base, kind: 'cash_flow', action: 'NRA Tax Adj', amountCents: -30 };
    if (i % 9 === 3) return { ...base, kind: 'cash_flow', action: 'Distribution', amountCents: 100, type: 'distribution' };
    const qty = i % 4 ? -.25 : 1.5;
    return { ...base, kind: 'fill', qty, action: qty > 0 ? 'Buy' : 'Sell', amountCents: -Math.round(price * qty) - 1 };
};

it('different cost bases, fractions, taxes and fees agree at every sampled date', () => {
    const books = [1511, 3501].map(price => Array.from({ length: 600 }, (_, i) => sample(i, price)).reverse());
    const ABC = Array.from({ length: 600 }, (_, i) => ({ date: addDays(start, i * 3), close: (i % 37) + 10.72 }));
    const history = accountHistory(books, { ABC }, ABC.at(-1)!.date);
    expect(history.length).toBe(110);
    for (const row of history) {
        const prices = { ABC: ABC.filter(p => p.date <= row.date).at(-1)?.close };
        const totals = sumTotals(books.map(book => valueLedger(book.filter(e => e.effectiveDate <= row.date), prices).totals));
        expect(row.gainCents).toEqual(totals.totalReturnCents);
        expect(row.distNetCents).toEqual(totals.distributionsNetCents);
    }
});
it('snapshots are independent, simultaneous trades use buy before sell, rewinds fail', () => {
    const sell = { ...sample(1, 4000), effectiveDate: start, postedDate: start };
    const replay = ledgerReplay([sell, sample(0, 2000)]);
    const a = replay(start, { ABC: 20 });
    expect(a.positions[0].qty).toBe(1.25);
    expect(replay(start, { ABC: 40 }).totals.totalReturnCents).toBe(a.totals.totalReturnCents! + 2500);
    expect(() => replay('2020-01-01', {})).toThrow(RangeError);
});
it('handles empty and future ledgers without manufacturing gains', () => {
    expect(accountHistory([], {}, start)).toEqual([]);
    expect(accountHistory([[sample(4, 2000)]], {}, start)).toEqual([]);
    expect(accountHistory([[sample(0, 2000)]], {}, start)[0]).toMatchObject({ gainCents: null, gaps: ['ABC'] });
});
it('cache isolates users and invalidates corrected quotes on the same day', () => {
    const accounts = [[sample(0, 2000)]];
    const bars = { ABC: [{ date: start, close: 20 }] };
    const first = cachedHistory('one', accounts, bars, start);
    expect(cachedHistory('one', accounts, bars, start)).toBe(first);
    expect(cachedHistory('two', accounts, bars, start)).not.toBe(first);
    bars.ABC[0].close = 25;
    expect(cachedHistory('one', accounts, bars, start)[0].gainCents).toBe(first[0].gainCents! + 750);
});
it('bounds payload when the maximum drawdown persists and preserves endpoints', () => {
    const points = buildSeries(Array.from({ length: 5000 }, (_, i) => ({
        date: addDays(start, i), close: i ? 40 : 100, open: 40, high: 100, low: 40, divCash: 0, splitFactor: 1,
    })), .3);
    const held = curve(points, start, 'held')!;
    expect(held.line.length).toBeLessThanOrEqual(262);
    expect(held.line.at(-1)).toEqual([-.6, -.6]);
    expect(held.worst).toBe(-.6);
    expect(curve(points, start, '3y')?.gain).toBe(0);
    expect(curve([], start, '1y')).toBeNull();
});
