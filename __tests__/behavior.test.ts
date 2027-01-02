import { describe, expect, it } from 'vitest';
import { basketAt, DEFAULT_POLICY, type PolicyVersion } from '@/lib/policy';
import { blocksOf, focusShare, isOffPlanFill, planBuyDates, summarize, BLOCK_DAYS, type BlockEvent } from '@/lib/behavior';

const DAY = 24 * 60 * 60 * 1000;
const t0 = Date.UTC(2027, 0, 4);

describe('off-plan fills', () => {
    const dates = planBuyDates('2027-01-20');
    const basket = ['QQQI', 'VOO'];
    it('accepts a basket buy inside the plan windows', () => {
        expect(dates[0]).toBe('2026-12-09'); // funding day 8 (R9)
        expect(isOffPlanFill({ id: 'a', date: '2026-12-09', symbol: 'QQQI', qty: 3 }, dates, basket)).toBe(false);
        expect(isOffPlanFill({ id: 'b', date: '2026-12-16', symbol: 'VOO', qty: 1 }, dates, basket)).toBe(false);
    });
    it('judges a fill by the basket in force on its date (R7)', () => {
        const versions: PolicyVersion[] = [
            { version: 1, settings: DEFAULT_POLICY, reason: 'start', createdAt: '2026-12-01T00:00:00Z', effectiveAt: '2026-12-01T00:00:00Z' },
            { version: 2, settings: { ...DEFAULT_POLICY, etfTargets: [{ symbol: 'QQQI', weight: 7000 }, { symbol: 'VOO', weight: 3000 }] }, reason: 'add VOO', createdAt: '2026-12-13T00:00:00Z', effectiveAt: '2026-12-20T00:00:00Z' },
        ];
        const at = (date: string) => basketAt(versions, new Date(`${date}T21:00:00Z`));
        expect(isOffPlanFill({ id: 'f', date: '2026-12-16', symbol: 'VOO', qty: 1 }, dates, at('2026-12-16'))).toBe(true);
        expect(isOffPlanFill({ id: 'g', date: '2026-12-23', symbol: 'VOO', qty: 1 }, dates, at('2026-12-23'))).toBe(false);
    });
    it('flags sells, other symbols and buys before the plan started', () => {
        expect(isOffPlanFill({ id: 'c', date: '2026-12-16', symbol: 'QQQI', qty: -1 }, dates, basket)).toBe(true);
        expect(isOffPlanFill({ id: 'd', date: '2026-12-16', symbol: 'NVDA', qty: 1 }, dates, basket)).toBe(true);
        expect(isOffPlanFill({ id: 'e', date: '2026-11-20', symbol: 'QQQI', qty: 1 }, dates, basket)).toBe(true);
    });
});

describe('alternating blocks (A13)', () => {
    it('measures how long focus mode was on', () => {
        expect(focusShare([{ at: t0 + 7 * DAY, on: true }], t0, t0 + 28 * DAY)).toBeCloseTo(0.75);
        expect(focusShare([{ at: t0 - DAY, on: true }, { at: t0 + 14 * DAY, on: false }], t0, t0 + 28 * DAY)).toBeCloseTo(0.5);
    });

    it('splits events into four-week blocks with their focus state', () => {
        const toggles = [{ at: t0, on: true }, { at: t0 + BLOCK_DAYS * DAY, on: false }];
        const events: BlockEvent[] = [
            { at: t0 + DAY, type: 'page_view' },
            { at: t0 + 2 * DAY, type: 'regret_score', score: 2 },
            { at: t0 + 29 * DAY, type: 'page_view' },
            { at: t0 + 30 * DAY, type: 'page_view' },
            { at: t0 + 31 * DAY, type: 'off_plan_fill' },
            { at: t0 + 32 * DAY, type: 'regret_score', score: 4 },
            { at: t0 + 33 * DAY, type: 'regret_score', score: null }, // skipped
        ];
        const blocks = blocksOf(events, toggles, t0, t0 + 60 * DAY);
        expect(blocks).toHaveLength(3);
        expect(blocks[0]).toMatchObject({ state: 'on', pageViews: 1, offPlanFills: 0, regretMean: 2, partial: false });
        expect(blocks[1]).toMatchObject({ state: 'off', pageViews: 2, offPlanFills: 1, regretMean: 4, regretCount: 1 });
        expect(blocks[2].partial).toBe(true);
        const s = summarize(blocks);
        expect(s.on).toEqual({ blocks: 1, pageViews: 1, offPlanFills: 0, unknownFills: 0, regretMean: 2 });
        expect(s.off).toEqual({ blocks: 1, pageViews: 2, offPlanFills: 1, unknownFills: 0, regretMean: 4 });
    });
});
