import { afterEach, describe, expect, it, vi } from 'vitest';

// Review of R14–R18: the shadow record settles each week on the buy date it was predicted for, and the month
// calendar's fill status in a boundary week ends the last buy's window at d1.
const h = vi.hoisted(() => ({
    shadow: [] as Record<string, unknown>[],
    settled: [] as { limit: number; buyDate: string }[],
    fills: [] as { effectiveDate: string }[],
}));
vi.mock('@/database/mongoose', () => ({ connectToDatabase: async () => ({}) }));
vi.mock('@/lib/portfolio', () => ({ roleAccount: async () => 'schwab' }));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserIdForRead: async () => 'u1' }));
vi.mock('@/lib/market/daily-bars', () => ({ getDailyBarsResult: async () => ({ bars: [{ date: '2027-01-01', close: 1, low: 1 }] }) }));
vi.mock('@/lib/market/freshness', () => ({ lastCompleteSession: () => '2099-12-31' }));
vi.mock('@/lib/shadow/simulate', async (orig) => ({
    ...(await orig<typeof import('@/lib/shadow/simulate')>()),
    predictWeek: () => ({ predictedLimit: 100, predictedLadder: [] }),
    settleWeek: (_bars: unknown, buyDate: string, plan: { predictedLimit: number }) => {
        h.settled.push({ limit: plan.predictedLimit, buyDate });
        return { ruleFill: 100, shadowFill: 99 };
    },
}));
vi.mock('@/database/models/shadow-prediction.model', () => ({
    shadowPredictionModel: () => ({
        find: () => ({ lean: async () => h.shadow, sort: () => ({ lean: async () => h.shadow }) }),
        updateOne: async () => ({ upsertedCount: 1 }),
    }),
}));
vi.mock('@/lib/policy-store', () => ({ readPolicyVersions: async () => [] }));
vi.mock('@/lib/plan-schedule', () => ({ readPlanSchedule: async () => ({ funding: [], closed: new Set() }) }));
vi.mock('@/database/models/events-calendar.model', () => ({ calendarEventModel: () => ({ find: () => ({ lean: async () => [] }) }) }));
vi.mock('@/database/models/market-daily-bar.model', () => ({ marketDailyBarModel: () => ({ find: () => ({ lean: async () => [] }) }) }));
vi.mock('@/lib/ledger/visible', () => ({ visibleEntries: async () => ({}) }));
vi.mock('@/database/models/ledger.model', () => ({ fillModel: () => ({ find: () => ({ lean: async () => h.fills }) }) }));

import { syncShadow } from '@/lib/shadow/store';
import { readCalendarExtras } from '@/lib/calendar/extras';

afterEach(() => { vi.useRealTimers(); h.shadow = []; h.settled = []; h.fills = []; });

describe('review of R14–R18', () => {
    it('settles a recorded week on its own buy date, also when the schedule no longer has that week', async () => {
        vi.useFakeTimers({ now: new Date('2027-01-20T23:00:00Z'), toFake: ['Date'] });
        // Recorded for Thursday Jan 7 under an older schedule; today's schedule buys on other days
        h.shadow = [{ signal: 'ladder', symbol: 'QQQI', weekStart: '2027-01-04', buyDate: '2027-01-07', settledAt: null,
            predictedLimit: 123, predictedLadder: [{ leg: 1, limitCents: 123 }, { leg: 2, limitCents: 120 }, { leg: 3, limitCents: 118 }] }];
        await syncShadow({ funding: [], closed: new Set() });
        expect(h.settled).toContainEqual({ buyDate: '2027-01-07', limit: 123 });
        // and never against a different day of the same week
        expect(h.settled.filter((s) => s.buyDate !== '2027-01-07' && s.buyDate >= '2027-01-04' && s.buyDate < '2027-01-11')).toEqual([]);
    });

    it('a fill on d1 does not tick the boundary week\'s last buy', async () => {
        // funding day 8: 2027-02-08 (Mon) is January's last buy, 2027-02-09 (Tue) February's d1
        h.fills = [{ effectiveDate: '2027-02-09' }];
        const x = await readCalendarExtras('u1', '2027-02-01', '2027-02-28', ['2027-02-08', '2027-02-09'], '2027-02-12');
        expect(x.filled).toEqual({ '2027-02-08': false, '2027-02-09': true });
    });
});
