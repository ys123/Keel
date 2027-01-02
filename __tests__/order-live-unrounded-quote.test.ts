import { describe, expect, it } from 'vitest';
import { compareLive } from '@/lib/order-live';

// C-24: the live quote was rounded to cents before comparing with the
// limit, so 50.4011 against a 50.40 limit was reported as filling.
// compareLive takes the unrounded quote in dollars; priceCents in the
// result is only for display.
describe('live quote compared before rounding (C-24)', () => {
    it('50.4011 is above a 50.40 limit, not filling', () => {
        const above = compareLive(50.4011, 5040)!;
        expect(above.kind).toBe('above');
        expect(above.priceCents).toBe(5040); // display still rounds to cents
        expect(above.kind === 'above' && above.pct).toBeCloseTo(50.4011 / 50.40 - 1, 12);
    });

    it('at or under the limit still fills, including exact cents', () => {
        expect(compareLive(50.40, 5040)).toMatchObject({ kind: 'fills', priceCents: 5040 });
        expect(compareLive(50.3999, 5040)).toMatchObject({ kind: 'fills', priceCents: 5040 });
        expect(compareLive(50.10, 5035)).toEqual({ kind: 'fills', priceCents: 5010, limitCents: 5035 });
    });

    it('a half-cent quote displays rounded up and is above the lower limit', () => {
        expect(compareLive(50.405, 5040)).toMatchObject({ kind: 'above', priceCents: 5041 });
        expect(compareLive(0, 5040)).toBeNull();
        expect(compareLive(Number.NaN, 5040)).toBeNull();
    });
});
