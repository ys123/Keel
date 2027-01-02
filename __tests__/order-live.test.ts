import { describe, expect, it } from 'vitest';
import { compareLive, isRegularHours, shouldPollFinnhub, STREAM_SILENCE_MS } from '@/lib/order-live';

describe('live price on the order card', () => {
    it('says whether today\'s price would fill the limit, and by how much it is over', () => {
        expect(compareLive(50.10, 5035)).toEqual({ kind: 'fills', priceCents: 5010, limitCents: 5035 });
        expect(compareLive(50.35, 5035)).toMatchObject({ kind: 'fills' });
        const above = compareLive(50.60, 5035)!;
        expect(above.kind).toBe('above');
        expect(above.kind === 'above' && above.pct).toBeCloseTo(25 / 5035, 10);
        expect(compareLive(0, 5035)).toBeNull();
    });

    it('falls back to Finnhub only in regular hours after two silent minutes', () => {
        const mountedAt = 1_000_000;
        expect(shouldPollFinnhub({ now: mountedAt + STREAM_SILENCE_MS, mountedAt, lastStreamAt: null, marketOpen: true })).toBe(false);
        expect(shouldPollFinnhub({ now: mountedAt + STREAM_SILENCE_MS + 1, mountedAt, lastStreamAt: null, marketOpen: true })).toBe(true);
        expect(shouldPollFinnhub({ now: mountedAt + 10 * 60_000, mountedAt, lastStreamAt: mountedAt + 9 * 60_000, marketOpen: true })).toBe(false);
        expect(shouldPollFinnhub({ now: mountedAt + 10 * 60_000, mountedAt, lastStreamAt: null, marketOpen: false })).toBe(false);
    });

    it('knows regular hours', () => {
        expect(isRegularHours(9 * 60 + 29, true)).toBe(false);
        expect(isRegularHours(9 * 60 + 30, true)).toBe(true);
        expect(isRegularHours(16 * 60, true)).toBe(false);
        expect(isRegularHours(12 * 60, false)).toBe(false);
    });
});
