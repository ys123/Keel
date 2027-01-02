import { describe, expect, it } from 'vitest';
import { capOf, orderFor, sessionReference } from '@/lib/order-calc';
import { productCents } from '@/lib/ledger/money';

// C-23: 49.01 - 0.505 is exactly 48.505, which rounds to a 48.51 reference
// and a 48.75 limit at +0.5%. Binary subtraction gave 48.504999... and the
// card used 48.50 / 48.74, even judging a 48.74 fractional budget enough
// for a whole share.
describe('reference price at a half-cent boundary (C-23)', () => {
    it('subtracts the distribution in decimal, not binary', () => {
        expect(sessionReference(49.01, 1, 0.505)).toBe(48.505);
        expect(productCents(1, sessionReference(49.01, 1, 0.505))).toBe(4851);
        expect(capOf(4851, 0.005)).toBe(4875);
        expect(orderFor(4874, 4851, 'frac', 0.005).ok).toBe(false);
        expect(orderFor(4875, 4851, 'frac', 0.005)).toMatchObject({ ok: true, qh: 100, L: 4875 });
    });

    it('applies the split before the distribution, still exactly', () => {
        expect(sessionReference(98.02, 2, 0.505)).toBe(48.505);
        expect(productCents(1, sessionReference(98.02, 2, 0.505))).toBe(4851);
    });

    it('no half-cent boundary in a grid loses a cent', () => {
        for (let closeCents = 4000; closeCents <= 6000; closeCents += 37) {
            for (let m = 0; m < 100; m += 7) {
                // dividend is m + 0.5 cents, so the exact reference is
                // closeCents - m - 0.5 cents and must round up.
                const dividend = (2 * m + 1) / 200;
                expect(productCents(1, sessionReference(closeCents / 100, 1, dividend)))
                    .toBe(closeCents - m);
            }
        }
    });

    it('non-terminating splits and invalid inputs keep their old behaviour', () => {
        expect(productCents(1, sessionReference(100, 3, 0))).toBe(3333);
        expect(sessionReference(10, 1, 11)).toBe(0);
        expect(sessionReference(100, 0, 1)).toBe(0);
        expect(sessionReference(50, 1, 0)).toBe(50);
    });
});
