import { describe, expect, it } from 'vitest';
import { BASE_T, MIN_EDGE, MIN_WEEKS, evaluateGate, inverseNormal, tThreshold, upperTail } from '@/lib/shadow/gates';

describe('shadow gates (A12)', () => {
    it('fixes 26 weeks, 0.1% and t >= 3', () => {
        expect(MIN_WEEKS).toBe(26);
        expect(MIN_EDGE).toBe(0.001);
        expect(BASE_T).toBe(3);
        expect(tThreshold(1)).toBe(3);
    });

    it('raises t by Bonferroni for several signals', () => {
        expect(upperTail(3)).toBeCloseTo(0.0013499, 6);
        expect(inverseNormal(0.975)).toBeCloseTo(1.959964, 5);
        expect(tThreshold(2)).toBeCloseTo(3.2051, 3);
        expect(tThreshold(5)).toBeCloseTo(3.4601, 3);
        expect(tThreshold(10)).toBeGreaterThan(tThreshold(5));
    });

    it('passes only with enough weeks, a big enough edge and a high enough t', () => {
        const steady = (n: number, mean: number) => Array.from({ length: n }, (_, i) => mean + (i % 2 ? 0.0005 : -0.0005));
        expect(evaluateGate(steady(25, 0.003), 1)).toMatchObject({ weeks: 25, passed: false, status: 'collecting' });
        // C-09: ideal edges alone never pass; the same series as executable edges does
        expect(evaluateGate(steady(26, 0.003), 1)).toMatchObject({ passed: false, basis: 'ideal' });
        expect(evaluateGate(steady(26, 0.003), 1, steady(26, 0.003))).toMatchObject({ passed: true, status: 'passed', basis: 'executable' });
        expect(evaluateGate(steady(26, 0.0008), 1, steady(26, 0.0008))).toMatchObject({ passed: false, status: 'failing' }); // under 0.1%
        const noisy = Array.from({ length: 26 }, (_, i) => 0.002 + (i % 2 ? 0.02 : -0.02));
        expect(evaluateGate(noisy, 1, noisy)).toMatchObject({ passed: false, status: 'failing' }); // t too low
        expect(evaluateGate([], 1)).toMatchObject({ weeks: 0, meanEdge: null, t: null });
    });
});
