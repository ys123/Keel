import { beforeEach, describe, expect, it, vi } from 'vitest';

// Review of R27-R31: the two chart lookups the browser makes on its own are rate-limited per account (an uncached
// symbol spends the Tiingo budget every account shares), and the watch data reads nothing from the ledger but the
// symbol's cash flows (R47: the after-tax line uses the distributions actually kept); never its fills.

const h = vi.hoisted(() => ({ limited: false, stored: true, keys: [] as string[], ledgerReads: 0, flowReads: 0 }));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserIdForRead: vi.fn(async () => 'u1'), requireUserId: vi.fn(async () => 'u1') }));
vi.mock('@/lib/rate-limit', () => ({ isRateLimited: vi.fn(async (key: string) => { h.keys.push(key); return h.limited; }) }));
vi.mock('@/lib/market/tiingo', () => ({ getTiingoIntraday: vi.fn(async () => ({ bars: [], plan: 'power' })) }));
vi.mock('@/lib/market/daily-bars', () => ({
    getDailyBarsResult: vi.fn(async () => ({
        bars: [
            { date: '2026-12-07', open: 10, high: 11, low: 9, close: 10.123456789, adjClose: 10, divCash: 0, splitFactor: 1, source: 'tiingo', fetchedAt: '2026-12-08T00:00:00Z' },
            { date: '2026-12-08', open: 10, high: 11, low: 9, close: 10.5, adjClose: 10.5, divCash: 0.1, splitFactor: 1, source: 'tiingo', fetchedAt: '2026-12-09T00:00:00Z' },
        ],
        stored: h.stored,
        freshness: { stale: false, expected: h.stored ? '2026-12-08' : '2026-12-07' },
    })),
}));
vi.mock('@/lib/actions/finnhub.actions', () => ({ getEarningsDates: vi.fn(async () => []) }));
vi.mock('@/lib/market/is-fund', () => ({ isFund: vi.fn(async () => true) }));
vi.mock('@/lib/portfolio', () => ({ getPortfolios: async () => [{ id: 'schwab' }] }));
vi.mock('@/database/mongoose', () => ({ connectToDatabase: vi.fn(async () => ({})) }));
const query = (rows: unknown[]) => ({ sort: () => query(rows), lean: async () => rows });
vi.mock('@/database/models/user-pref.model', () => ({ userPrefModel: () => ({ findOne: () => ({ lean: async () => ({ withholdingRate: 0.15 }) }) }) }));
vi.mock('@/database/models/events-calendar.model', () => ({ calendarEventModel: () => ({ find: () => query([]) }) }));
vi.mock('@/lib/ledger/visible', () => ({ visibleEntries: async () => ({}) }));
vi.mock('@/database/models/ledger.model', () => ({
    fillModel: () => ({ find: () => { h.ledgerReads++; return query([]); } }),
    cashFlowModel: () => ({ find: () => { h.flowReads++; return query([]); } }),
}));
vi.mock('server-only', () => ({}));

import { getIntraday, getWatchData } from '@/lib/actions/chart.actions';

describe('chart lookups from the browser', () => {
    beforeEach(() => { h.limited = false; h.stored = true; h.keys = []; h.ledgerReads = 0; h.flowReads = 0; });

    it('getWatchData counts against a per-account limit and reads no fills, only the symbol’s cash flows', async () => {
        const got = await getWatchData('qqqi');
        expect(h.keys).toEqual(['watch-data:u1']);
        expect(got?.symbol).toBe('QQQI');
        expect(got?.withholding).toBe(0.15);
        expect(h.ledgerReads).toBe(0);
        expect(h.flowReads).toBe(1);
        expect(got?.keptCount).toBe(0);
        expect(got).not.toHaveProperty('fills');
        expect(got).not.toHaveProperty('avgCost');
        // Rounded for the page payload
        expect(got?.points[0].price).toBe(10.1235);
    });

    it('does not count an unfinished daily row as a confirmed close for a non-stored ticker', async () => {
        h.stored = false;
        const data = await getWatchData('QQQI');
        expect(data?.lastDate).toBe('2026-12-07');
        expect(data?.points).toHaveLength(1);
        expect(data?.dividends).toHaveLength(0);
    });

    it('over the limit: nothing, and no Tiingo call', async () => {
        h.limited = true;
        const { getTiingoIntraday } = await import('@/lib/market/tiingo');
        vi.mocked(getTiingoIntraday).mockClear();
        expect(await getWatchData('QQQ')).toBeNull();
        expect(await getIntraday('QQQ')).toBeNull();
        expect(h.keys).toEqual(['watch-data:u1', 'intraday:u1']);
        expect(getTiingoIntraday).not.toHaveBeenCalled();
    });

    it('a malformed symbol is refused before the limit is spent', async () => {
        expect(await getWatchData('../x')).toBeNull();
        expect(await getIntraday('')).toBeNull();
        expect(h.keys).toEqual([]);
    });
});
