import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// R61 (B229-B232): "Pull now" for Tiingo, Alpha Vantage and Finnhub.
const h = vi.hoisted(() => ({
    limits: new Map<string, number>(),
    basket: ['QQQI'] as string[],
    held: ['QQQI', 'SCHD', 'AAPL'] as string[],
    watched: ['NVDA', 'SCHD'] as string[],
    etps: new Set(['QQQI', 'SCHD', 'JEPQ', 'VOO', 'SGOV', 'TLT']),
    avUsed: 0,
    owner: 'user-a',
    sync: vi.fn(async () => ({ stored: 30, behind: 5, added: 1, updated: 3, failed: 1, remaining: 0, requests: 5, failures: { XYZ: 'noData' as const } })),
    refetchEtf: vi.fn<(s: string) => Promise<'ok'>>(async () => 'ok'),
    refetchQuotes: vi.fn(async (symbols: string[]) => symbols.length),
    audit: vi.fn(async () => {}),
    keys: { tiingo: 'tiingo-secret-key-123456', alphavantage: 'av-secret-key-123456', finnhub: ['finnhub-secret-key-123456'] },
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/database/mongoose', () => ({ connectToDatabase: vi.fn(async () => ({})) }));
vi.mock('@/database/models/ledger.model', () => ({ fillModel: () => ({ distinct: async () => h.held }) }));
vi.mock('@/database/models/watchlist.model', () => ({ watchlistModel: () => ({ distinct: async () => h.watched }) }));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'user-a' }));
vi.mock('@/lib/rate-limit', () => ({
    isRateLimited: vi.fn(async (key: string, max: number) => {
        const n = (h.limits.get(key) ?? 0) + 1;
        h.limits.set(key, n);
        return n > max;
    }),
}));
vi.mock('@/lib/audit', () => ({ recordAudit: h.audit }));
vi.mock('@/lib/market/daily-bars', () => ({ syncStoredBars: h.sync }));
vi.mock('@/lib/policy-store', () => ({ readPolicySymbols: async () => h.basket }));
vi.mock('@/lib/secrets/api-keys', () => ({
    getBackgroundTiingoCredentials: async () => ({ key: h.keys.tiingo, plan: 'starter' }),
    getApiKey: async (p: string) => (p === 'alphavantage' ? h.keys.alphavantage : ''),
    ownerUserId: async () => h.owner,
}));
vi.mock('@/lib/secrets/finnhub-keys', () => ({ getFinnhubKeys: async () => h.keys.finnhub }));
vi.mock('@/lib/market/finnhub-client', () => ({ refetchQuotes: h.refetchQuotes }));
vi.mock('@/lib/actions/finnhub.actions', () => ({ isUsEtp: async (s: string) => h.etps.has(s) }));
vi.mock('@/lib/actions/fundamentals.actions', () => ({
    ALPHA_VANTAGE_DAILY_CAP: 25,
    alphaVantageUsedToday: async () => h.avUsed,
    refetchEtfProfile: vi.fn(async (s: string) => { h.avUsed++; return h.refetchEtf(s); }),
}));

import { pullNow } from '@/lib/actions/pull.actions';

beforeEach(() => {
    h.limits.clear();
    h.avUsed = 0;
    h.owner = 'user-a';
    h.basket = ['QQQI'];
    h.held = ['QQQI', 'SCHD', 'AAPL'];
    h.sync.mockClear();
    h.refetchEtf.mockClear();
    h.refetchQuotes.mockClear();
    h.audit.mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('Tiingo pull (B229)', () => {
    it('runs syncStoredBars once; a second click within a minute is refused; counts as the run said', async () => {
        const r = await pullNow('tiingo');
        expect(h.sync).toHaveBeenCalledTimes(1);
        expect(r).toMatchObject({ ok: true, provider: 'tiingo', updated: 3, added: 1, failed: 1, remaining: 0, requests: 5, reasons: ['noData'] });
        expect(await pullNow('tiingo')).toEqual({ ok: false, error: 'rate-limited' });
        expect(h.sync).toHaveBeenCalledTimes(1);
        expect(h.audit).toHaveBeenCalledWith('user-a', 'tiingo', 'pull', 'ok');
        // recorded as a manual run: the crontab's "last run" label (R64) doesn't count it
        expect(h.sync).toHaveBeenCalledWith(expect.any(Date), 'manual');
    });

    it('only the instance owner: the fill runs on the background (owner\'s or .env) key for every stored symbol', async () => {
        h.owner = 'someone-else';
        expect(await pullNow('tiingo')).toEqual({ ok: false, error: 'owner-only' });
        h.owner = '';
        h.limits.clear();
        expect(await pullNow('tiingo')).toEqual({ ok: false, error: 'owner-only' });
        expect(h.sync).not.toHaveBeenCalled();
    });

    it('exports no function that takes a user id (every export of a "use server" file is browser-callable)', async () => {
        const mod = await import('@/lib/actions/pull.actions');
        expect(Object.keys(mod).sort()).toEqual(['getPullStatus', 'pullNow']);
    });
});

describe('Alpha Vantage pull (B230)', () => {
    it('only basket ∪ held ETFs, at most 5 a click', async () => {
        h.basket = ['QQQI', 'JEPQ', 'VOO'];
        h.held = ['QQQI', 'SCHD', 'AAPL', 'SGOV', 'TLT', 'MSFT'];
        const r = await pullNow('alphavantage');
        const asked = h.refetchEtf.mock.calls.map((c) => (c as unknown as [string])[0]);
        expect(asked).toHaveLength(5);
        for (const s of asked) expect(['QQQI', 'JEPQ', 'VOO', 'SCHD', 'SGOV', 'TLT']).toContain(s);
        expect(asked).not.toContain('AAPL');
        expect(asked).not.toContain('MSFT');
        expect(r).toMatchObject({ ok: true, provider: 'alphavantage', requested: 5, refreshed: 5, usedToday: 5, cap: 25 });
    });
    it('stops at 25 a day', async () => {
        h.avUsed = 23;
        const r = await pullNow('alphavantage');
        expect(r).toMatchObject({ ok: true, requested: 2, usedToday: 25, left: 0 });
        h.limits.clear();
        expect(await pullNow('alphavantage')).toEqual({ ok: false, error: 'quota' });
    });
});

describe('Finnhub pull (B231)', () => {
    it('refetches the quotes of watchlist ∪ holdings only', async () => {
        const r = await pullNow('finnhub');
        expect(h.refetchQuotes).toHaveBeenCalledTimes(1);
        const symbols = (h.refetchQuotes.mock.calls[0] as unknown as [string[]])[0];
        expect([...symbols].sort()).toEqual(['AAPL', 'NVDA', 'QQQI', 'SCHD']);
        expect(r).toMatchObject({ ok: true, provider: 'finnhub', refreshed: 4, symbols: 4 });
    });
    it('at most 60 symbols', async () => {
        h.watched = Array.from({ length: 80 }, (_, i) => `S${i}`);
        await pullNow('finnhub');
        expect((h.refetchQuotes.mock.calls[0] as unknown as [string[]])[0]).toHaveLength(60);
        h.watched = ['NVDA', 'SCHD'];
    });
    it('without a key: refused', async () => {
        const keys = h.keys.finnhub;
        h.keys.finnhub = [];
        expect(await pullNow('finnhub')).toEqual({ ok: false, error: 'no-key' });
        h.keys.finnhub = keys;
    });
});

describe('No secret in the answers (B232)', () => {
    it.each(['tiingo', 'alphavantage', 'finnhub'] as const)('%s', async (p) => {
        const json = JSON.stringify(await pullNow(p));
        for (const secret of [h.keys.tiingo, h.keys.alphavantage, ...h.keys.finnhub]) expect(json).not.toContain(secret);
        expect(json).not.toMatch(/ciphertext|authTag|apikey|token/i);
    });
});
