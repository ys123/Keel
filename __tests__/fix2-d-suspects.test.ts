// PR#177 fix round batch D: L6 suspects S1/S2/S3/S6 regression + falsification evidence.
import { describe, expect, it } from 'vitest';
import { missedBuys, type QualityBar, type QualityFill } from '@/lib/review/fill-quality';
import { sessionReference } from '@/lib/order-calc';
import { productCents, totalProductCents } from '@/lib/ledger/money';
import { compareLive } from '@/lib/order-live';
import { monthEvidenceCents, nextMonthHistory } from '@/lib/order-settings';

const bars: QualityBar[] = [];
for (let t = Date.UTC(2026, 10, 2); t <= Date.UTC(2026, 11, 31); t += 86400000) {
    const d = new Date(t).toISOString().slice(0, 10);
    const w = new Date(t).getUTCDay();
    if (w !== 0 && w !== 6) bars.push({ date: d, open: 50, high: 50, low: 50, close: 50 });
}

describe('L6-S2 same-day same-symbol next price must not depend on write order', () => {
    const run = (fills: QualityFill[]) => missedBuys({
        dates: ['2026-12-14'], weekEnd: () => '2026-12-18', fills,
        barsBySymbol: { QQQI: bars }, plannedSymbol: () => 'QQQI',
        plannedAmount: () => null,
        planFor: () => ({ symbol: 'QQQI', amountCents: null, legs: [{ limit: 5000, shares: 10 }], basis: 'saved' }),
    });
    it('two fills on the next-buy day blend by quantity, whichever id came first', () => {
        const a = run([
            { id: 'a', account: 'schwab', symbol: 'QQQI', date: '2026-12-21', qty: 10, price: 110 },
            { id: 'b', account: 'schwab', symbol: 'QQQI', date: '2026-12-21', qty: 10, price: 90 },
        ]);
        const b = run([
            { id: 'a', account: 'schwab', symbol: 'QQQI', date: '2026-12-21', qty: 10, price: 90 },
            { id: 'b', account: 'schwab', symbol: 'QQQI', date: '2026-12-21', qty: 10, price: 110 },
        ]);
        expect(a).toHaveLength(1);
        expect(a[0].next).toEqual({ date: '2026-12-21', price: 100 });
        expect(a[0].costCents).toBe(10 * (10000 - 5000));
        expect(b[0].next).toEqual(a[0].next);
        expect(b[0].costCents).toBe(a[0].costCents);
    });
    it('quantity weights the blend; a single fill is unchanged', () => {
        const m = run([
            { id: 'a', account: 'schwab', symbol: 'QQQI', date: '2026-12-21', qty: 30, price: 110 },
            { id: 'b', account: 'schwab', symbol: 'QQQI', date: '2026-12-21', qty: 10, price: 90 },
            { id: 'c', account: 'schwab', symbol: 'QQQI', date: '2026-12-22', qty: 10, price: 200 },
        ]);
        expect(m[0].next?.price).toBe(105);
        const single = run([{ id: 'a', account: 'schwab', symbol: 'QQQI', date: '2026-12-21', qty: 3, price: 55.25 }]);
        expect(single[0].next).toEqual({ date: '2026-12-21', price: 55.25 });
    });
});

describe('L6-S1 month amount evidence is as of the buy week, not today', () => {
    it('confirming a past cycle today does not manufacture evidence for its ended weeks', () => {
        const h = nextMonthHistory({}, {}, { '2026-11': '1000' }, '2027-01-02');
        expect(monthEvidenceCents(h['2026-11'], 100000, '2026-11-13')).toBeNull();
        expect(monthEvidenceCents(h['2026-11'], 100000, '2027-01-08')).toBe(100000);
    });
    it('clearing or shrinking after the week ended does not revoke/shrink that week', () => {
        let h = nextMonthHistory({}, {}, { '2026-12': '1000' }, '2026-12-01');
        h = nextMonthHistory(h, { '2026-12': '1000' }, {}, '2027-01-02');
        expect(monthEvidenceCents(h['2026-12'], 0, '2026-12-18')).toBe(100000);
        let h2 = nextMonthHistory({}, {}, { '2026-12': '1000' }, '2026-12-01');
        h2 = nextMonthHistory(h2, { '2026-12': '1000' }, { '2026-12': '10' }, '2027-01-02');
        expect(monthEvidenceCents(h2['2026-12'], 1000, '2026-12-18')).toBe(100000);
        expect(monthEvidenceCents(h2['2026-12'], 1000, '2027-01-08')).toBe(1000);
    });
    it('clearing inside the buy week cancels that week; legacy amounts stay grandfathered', () => {
        let h = nextMonthHistory({}, {}, { '2026-12': '1000' }, '2026-12-01');
        h = nextMonthHistory(h, { '2026-12': '1000' }, {}, '2026-12-16');
        expect(monthEvidenceCents(h['2026-12'], 0, '2026-12-18')).toBeNull();
        expect(monthEvidenceCents(undefined, 100000, '2026-12-18')).toBe(100000);
        expect(monthEvidenceCents(undefined, 0, '2026-12-18')).toBeNull();
        // first edit of a legacy amount seeds the old value, so past weeks keep their evidence
        const seeded = nextMonthHistory({}, { '2026-11': '800' }, { '2026-11': '900' }, '2027-01-02');
        expect(monthEvidenceCents(seeded['2026-11'], 90000, '2026-11-13')).toBe(80000);
    });
});

describe('L6-S3 sessionReference half-cent survives the productCents path every caller uses', () => {
    it('48.505 rounds to 4851 cents, never 4850', () => {
        expect(productCents(1, sessionReference(49.01, 1, 0.505))).toBe(4851);
        expect(productCents(1, sessionReference(1.13, 1, 0.095))).toBe(104);
    });
});

describe('L6-S6 extreme exponents stay bounded (double exponent range)', () => {
    it('productCents/totalProductCents/compareLive return promptly on extreme inputs', () => {
        expect(productCents(1e308, 1)).toBe(Infinity); // cents overflow the double range, but it returns at once
        expect(totalProductCents([[1e-308, 1e-308]])).toBe(0);
        expect(compareLive(1e308, 5000)?.kind).toBe('above');
        expect(compareLive(5e-324, 5000)?.kind).toBe('fills');
    });
});
