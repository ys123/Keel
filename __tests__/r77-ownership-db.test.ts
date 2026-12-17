// R77: 13F holders and peers are asked at most once a week per symbol, whoever opens the tab, and a failing source
// never throws (B291, B292).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('@/lib/better-auth/auth', () => ({ requireUserIdForRead: async () => 'u1' }));
vi.mock('@/lib/market/is-fund', () => ({ isFund: async (s: string) => s === 'QQQ' }));
const av = vi.fn();
vi.mock('@/lib/actions/fundamentals.actions', () => ({ fetchAlphaVantageUncached: (...a: unknown[]) => av(...a) }));
const finnhub = vi.fn();
vi.mock('@/lib/market/finnhub-client', () => ({ FINNHUB_BASE_URL: 'https://finnhub.test', request: (...a: unknown[]) => finnhub(...a) }));

import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { getCompanyRelations, resetCompanyRelationsInFlight } from '@/lib/actions/company-relations.actions';
import { connectToDatabase } from '@/database/mongoose';
import { companyRelationModel } from '@/database/models/company-relation.model';

const BODY = { total_institutional_holders: '2', holdings: [{ holder_name: 'VANGUARD GROUP INC', shares_held: '10', shares_changed: '1', change_type: 'increased', last_reported: '2026-09-30' }] };

beforeAll(startMemoryDb, 120_000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    await clearMemoryDb();
    await resetCompanyRelationsInFlight();
    av.mockReset();
    finnhub.mockReset();
    vi.useRealTimers();
});

describe('weekly cache', () => {
    it('a second open within the week asks neither source again; after a week both are asked again', async () => {
        av.mockResolvedValue({ ok: true, body: BODY });
        finnhub.mockResolvedValue(['MSFT', 'ORCL']);
        const first = await getCompanyRelations('msft');
        expect(first.institutions?.holders[0].name).toBe('VANGUARD GROUP INC');
        expect(first.peers).toEqual(['ORCL']);
        expect(av).toHaveBeenCalledWith('INSTITUTIONAL_HOLDINGS', { symbol: 'MSFT' }, expect.any(Number));
        expect(finnhub).toHaveBeenCalledWith('https://finnhub.test/stock/peers?symbol=MSFT');

        expect(await getCompanyRelations('MSFT')).toEqual(first);
        expect(av).toHaveBeenCalledTimes(1);
        expect(finnhub).toHaveBeenCalledTimes(1);

        const Relation = companyRelationModel(await connectToDatabase());
        await Relation.updateMany({}, { $set: { until: new Date(Date.now() - 1) } });
        await getCompanyRelations('MSFT');
        expect(av).toHaveBeenCalledTimes(2);
        expect(finnhub).toHaveBeenCalledTimes(2);
    });

    it('a plan refusal is remembered a week and hides holders; a Finnhub failure hides peers without throwing', async () => {
        av.mockResolvedValue({ ok: false, error: 'plan' });
        finnhub.mockRejectedValue(new Error('Fetch failed 500'));
        expect(await getCompanyRelations('AMD')).toEqual({ institutions: null, peers: null });
        await getCompanyRelations('AMD');
        expect(av).toHaveBeenCalledTimes(1);
        const doc = await companyRelationModel(await connectToDatabase()).findOne({ symbol: 'AMD', kind: 'institutions' }).lean();
        expect(doc?.error).toBe('plan');
        expect(doc!.until.getTime() - doc!.fetchedAt.getTime()).toBe(7 * 24 * 3600_000);
    });

    it('no Alpha Vantage key stores nothing, so a key added later shows holders at once', async () => {
        av.mockResolvedValueOnce(null).mockResolvedValueOnce({ ok: true, body: BODY });
        finnhub.mockResolvedValue([]);
        expect((await getCompanyRelations('NVDA')).institutions).toBeNull();
        expect((await getCompanyRelations('NVDA')).institutions?.holders).toHaveLength(1);
    });

    it('funds, foreign and malformed symbols spend no request', async () => {
        for (const s of ['QQQ', 'BHP:ASX', '<x>', 42]) expect(await getCompanyRelations(s)).toEqual({ institutions: null, peers: null });
        expect(av).not.toHaveBeenCalled();
        expect(finnhub).not.toHaveBeenCalled();
    });

    it('two opens at the same time share one request', async () => {
        av.mockImplementation(() => new Promise((r) => setTimeout(() => r({ ok: true, body: BODY }), 30)));
        finnhub.mockResolvedValue(['X']);
        await Promise.all([getCompanyRelations('TSLA'), getCompanyRelations('TSLA')]);
        expect(av).toHaveBeenCalledTimes(1);
    });
});
