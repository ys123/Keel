import { describe, expect, it } from 'vitest';
import { orderBudget } from '@/lib/order-budget';
import { buyDates } from '@/lib/nyse-calendar';

// C2 / B-11 / C-21: on the buy day itself, after the fill is reconciled, the
// budget card used to show spent without today's fill and split the rest
// across one slot too many (853 / 5 = 170.60 instead of 853 / 4 = 213.25).
// Amounts are integer cents. Scenario: monthly 1000, five buy days, fills at
// 49.00 (3/4/4/4/5 shares), cash is what is left of the 1000.
const dates = ['2027-01-11', '2027-01-19', '2027-01-25', '2027-02-01', '2027-02-08'];
const paid = [14700, 19600, 19600, 19600, 24500];
const targets = [20000, 21325, 21900, 23050, 26500];

function build(day: number, count: number) {
    const buys = paid.slice(0, count).map((spent, i) => ({ spent, date: dates[i], symbol: 'QQQI' }));
    const placed = buys.map(({ date, symbol }) => ({ date, symbol, carry: 0, ladder: false }));
    return {
        cycle: { key: '2027-01', year: 2027, month: 1, dates, next: dates[day] },
        monthly: () => 100000, override: () => null, cap: day < 3 ? 5025 : 5015,
        closed: new Set<string>(), funding: [], choices: {}, ladder: false,
        ledger: {
            cashCents: 100000 - buys.reduce((s, v) => s + v.spent, 0),
            importState: { state: 'ok' as const, days: 0 },
            reservations: Object.fromEntries(buys.map(b => [b.date, 0])),
            activity: { asOf: dates[day], from: '2027-01-01', buys, placed },
        },
    };
}

describe('budget on the buy day, before and after settlement (C2)', () => {
    for (const i of dates.keys()) {
        it(`${dates[i]} before the fill keeps today's share`, () => {
            const b = orderBudget(build(i, i));
            expect(b.amount).toBe(targets[i]);
            expect(b.remaining).toBe(5 - i);
            expect(b.spent).toBe(paid.slice(0, i).reduce((s, v) => s + v, 0));
        });

        it(`${dates[i]} after settlement counts today as spent and drops today's slot`, () => {
            const b = orderBudget(build(i, i + 1));
            const cash = build(i, i + 1).ledger.cashCents;
            const n = 4 - i;
            const base = n ? Math.floor(cash / n) : 0;
            const future = dates.slice(i + 1).map(d => b.plan[d].amount);
            const expected = Array.from({ length: n }, (_, j) => j < n - 1 ? base : cash - base * (n - 1));
            expect(b.spent).toBe(paid.slice(0, i + 1).reduce((s, v) => s + v, 0));
            expect(b.available).toBe(cash);
            expect(b.remaining).toBe(n);
            expect(future).toEqual(expected);
            expect(b.amount).toBe(0); // done today: no second order
            expect(b.done).toBe(true);
            // Today's slot keeps its original plan amount, not a future share.
            expect(b.plan[dates[i]].amount).toBe(20000);
        });

        if (i < 4) {
            it(`${dates[i]} settled view matches the next buy day's preview`, () => {
                const settled = orderBudget(build(i, i + 1));
                const nextDay = orderBudget(build(i + 1, i + 1));
                expect(settled.spent).toBe(nextDay.spent);
                expect(settled.available).toBe(nextDay.available);
                expect(dates.slice(i + 1).map(d => settled.plan[d].amount))
                    .toEqual(dates.slice(i + 1).map(d => nextDay.plan[d].amount));
            });
        }
    }

    it('a partial fill today locks its remaining reservation out of the future split', () => {
        const x = build(0, 1);
        x.ledger.activity.buys[0].spent = 10000;
        x.ledger.cashCents = 90000;
        x.ledger.reservations = { [dates[0]]: 5075 };
        const b = orderBudget(x);
        expect(b).toMatchObject({ spent: 10000, remaining: 4, available: 84925, amount: 0, pending: false });
        expect(dates.slice(1).map(d => b.plan[d].amount)).toEqual([21231, 21231, 21231, 21232]);
    });

    it('a placed order today without a fill or ticket holds its slot until reconciled', () => {
        const x = build(0, 0);
        x.ledger.activity.placed = [{ date: dates[0], symbol: 'QQQI', carry: 0, ladder: false }];
        x.ledger.reservations = {};
        const b = orderBudget(x);
        expect(b).toMatchObject({ spent: 0, remaining: 4, held: 20000, available: 80000, amount: 0, pending: true });
        expect(dates.slice(1).map(d => b.plan[d].amount)).toEqual([20000, 20000, 20000, 20000]);
        const verified = orderBudget({ ...x, verified: true });
        expect(verified).toMatchObject({ held: 0, available: 100000, amount: 0 });
        expect(dates.slice(1).map(d => verified.plan[d].amount)).toEqual([25000, 25000, 25000, 25000]);
    });

    it('an unlinked fill today still settles today\'s slot', () => {
        const x = build(0, 1);
        x.ledger.activity.placed = [];
        x.ledger.reservations = {};
        const b = orderBudget(x);
        expect(b).toMatchObject({ spent: 14700, remaining: 4, available: 85300, amount: 0, pending: false });
        expect(dates.slice(1).map(d => b.plan[d].amount)).toEqual([21325, 21325, 21325, 21325]);
    });

    it('a future-dated fill does not settle today', () => {
        const x = build(0, 0);
        x.ledger.activity.asOf = '2027-01-08';
        x.ledger.activity.buys = [{ spent: 14700, date: dates[0], symbol: 'QQQI' }];
        x.ledger.cashCents = 100000; // not posted yet, so the cash is still there
        const b = orderBudget(x);
        expect(b).toMatchObject({ spent: 0, remaining: 5, amount: 20000, done: false });
    });

    it('a merged boundary order settled today credits the carry once, the same day', () => {
        const jan = buyDates(2027, 1), feb = buyDates(2027, 2);
        const prev = jan.slice(0, -1).map(date => ({ date, spent: 18000, symbol: 'QQQI' }));
        const base = {
            cycle: { key: '2027-02', year: 2027, month: 2, dates: feb, next: feb[0] },
            monthly: () => 100000, override: () => null, cap: 5025,
            closed: new Set<string>(), funding: [], choices: { '2027-02-08': 'merge' as const }, ladder: false,
        };
        const ledger = (buys: typeof prev, placed: { date: string; symbol: string; carry: number; ladder: boolean }[],
            cashCents: number, reservations: Record<string, number>) => ({
            cashCents, importState: { state: 'ok' as const, days: 0 }, reservations,
            activity: { asOf: feb[0], from: '2027-01-01', buys, placed },
        });
        const first = orderBudget({ ...base, ledger: ledger(prev, [], 200000, {}) });
        expect(first.carry).toBeGreaterThan(0);
        const settled = orderBudget({
            ...base,
            ledger: ledger([...prev, { date: feb[0], spent: first.amount, symbol: 'QQQI' }],
                [{ date: feb[0], symbol: 'QQQI', carry: first.carry, ladder: false }],
                200000 - first.amount, { [feb[0]]: 0 }),
        });
        expect(settled.spent).toBe(first.amount - first.carry);
        expect(settled.remaining).toBe(feb.length - 1);
        expect(settled.amount).toBe(0);
        // The carry that went into today's merged order is still reported.
        expect(settled.carry).toBe(first.carry);
    });
});
