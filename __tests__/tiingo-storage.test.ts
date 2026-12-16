import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// R54: two storage rules instead of a priority list. In-memory collections with the query shapes daily-bars.ts uses.
type Row = { symbol: string; date: string; [k: string]: unknown };
type Status = { symbol: string; storedSince?: Date | null; origin?: string | null; lastDate?: string; lastViewedAt?: Date; viewedBy?: string[]; [k: string]: unknown };
const h = vi.hoisted(() => ({
    rows: [] as Row[],
    status: new Map<string, Status>(),
    held: [] as string[],
    basket: [] as string[],
    watched: [] as { symbol: string; addedAt: Date }[],
    plan: 'starter' as 'starter' | 'power',
    fetchHistory: vi.fn(),
    unstored: vi.fn(),
    caps: { starter: 30, power: 2_000 },
}));
const sorted = (rows: Row[], dir: 1 | -1) => [...rows].sort((a, b) => (a.date < b.date ? -dir : dir));
vi.mock('@/database/mongoose', () => ({ connectToDatabase: async () => ({}) }));
vi.mock('@/database/models/ledger.model', () => ({ fillModel: () => ({ distinct: async () => h.held }) }));
vi.mock('@/database/models/watchlist.model', () => ({ watchlistModel: () => ({ find: () => ({ lean: async () => h.watched }) }) }));
vi.mock('@/lib/policy-store', () => ({ readPolicySymbols: async () => h.basket }));
vi.mock('@/database/models/provider-event.model', () => ({ providerEventModel: () => ({ create: async () => undefined }) }));
vi.mock('@/lib/secrets/api-keys', () => ({ getBackgroundTiingoCredentials: async () => ({ key: 'k', plan: h.plan }) }));
vi.mock('@/lib/market/tiingo', () => ({ fetchTiingoHistory: h.fetchHistory, getUnstoredDailyBars: h.unstored }));
vi.mock('@/lib/tiingo-plan', async (orig) => {
    const real = await orig<typeof import('@/lib/tiingo-plan')>();
    return { ...real, tiingoLimits: (p: 'starter' | 'power') => ({ ...real.tiingoLimits(p), maxStored: h.caps[p] }) };
});
vi.mock('@/database/models/market-daily-bar.model', () => ({
    marketDailyBarModel: () => ({
        findOne: (f: { symbol: string }) => ({
            sort: (spec: { date: 1 | -1 }) => ({ lean: async () => sorted(h.rows.filter((r) => r.symbol === f.symbol), spec.date)[0] ?? null }),
        }),
        find: (f: { symbol: string }) => ({ sort: (spec: { date: 1 | -1 }) => ({ lean: async () => sorted(h.rows.filter((r) => r.symbol === f.symbol), spec.date) }) }),
        deleteMany: async (f: { symbol: string }) => { h.rows = h.rows.filter((r) => r.symbol !== f.symbol); },
        countDocuments: async (f: { symbol: string }) => h.rows.filter((r) => r.symbol === f.symbol).length,
        bulkWrite: async (ops: { updateOne: { filter: { symbol: string; date: string }; update: { $set: Row } } }[]) => {
            for (const { updateOne: { filter, update } } of ops) {
                h.rows = h.rows.filter((r) => !(r.symbol === filter.symbol && r.date === filter.date));
                h.rows.push({ ...update.$set });
            }
        },
    }),
}));
vi.mock('@/database/models/market-bar-status.model', () => ({
    marketBarStatusModel: () => ({
        find: (f: { storedSince?: { $ne: null } }) => ({ lean: async () => [...h.status.values()].filter((s) => !f.storedSince || s.storedSince) }),
        updateOne: async (f: { symbol: string; storedSince?: null; origin?: string | { $in: string[] }; lastSuccessAt?: null }, u: { $set: Partial<Status>; $addToSet?: { viewedBy: string } }, opts?: { upsert?: boolean }) => {
            const cur = h.status.get(f.symbol);
            if (!cur && !opts?.upsert) return { modifiedCount: 0 };
            if ('storedSince' in f && cur?.storedSince) return { modifiedCount: 0 };
            if ('lastSuccessAt' in f && cur?.lastSuccessAt) return { modifiedCount: 0 };
            const origins = typeof f.origin === 'object' ? f.origin.$in : f.origin === undefined ? null : [f.origin];
            if (origins && !origins.includes(cur?.origin as string)) return { modifiedCount: 0 };
            const next: Status = { ...(cur ?? { symbol: f.symbol }), ...u.$set };
            if (u.$addToSet) next.viewedBy = [...new Set([...(next.viewedBy ?? []), u.$addToSet.viewedBy])];
            h.status.set(f.symbol, next);
            return { modifiedCount: 1 };
        },
    }),
}));

import { getDailyBarsResult, getStoreState, resetDailyBarsState, syncStoredBars, forgetStoredSymbols } from '@/lib/market/daily-bars';
import { POWER_MAX_STORED, STARTER_MAX_STORED } from '@/lib/tiingo-plan';

const NOW = new Date('2026-12-07T23:00:00Z'); // Monday 18:00 New York: Monday's session is complete
const NEXT_DAY = new Date('2026-12-08T23:00:00Z');
const bar = (date: string) => ({ date, open: 1, high: 1, low: 1, close: 1, adjClose: 1, divCash: 0, splitFactor: 1, source: 'tiingo' as const, fetchedAt: NOW.toISOString() });
const history = async (_s: string, from: string) => ({ ok: true, bars: [bar('2026-12-04'), bar('2026-12-07'), bar('2026-12-08')].filter((b) => b.date >= from) });
const watch = (...symbols: string[]) => symbols.map((symbol, i) => ({ symbol, addedAt: new Date(Date.UTC(2026, 0, 1 + i)) }));
const stored = (symbol: string) => h.rows.some((r) => r.symbol === symbol);
const syncedSymbols = () => h.fetchHistory.mock.calls.map((c) => c[0]);

beforeEach(() => {
    resetDailyBarsState();
    h.rows = []; h.status.clear(); h.held = []; h.basket = []; h.watched = [];
    h.plan = 'starter';
    h.caps = { starter: 30, power: 2_000 };
    h.fetchHistory.mockReset();
    h.fetchHistory.mockImplementation(history);
    h.unstored.mockReset();
    h.unstored.mockResolvedValue([bar('2026-12-07')]);
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});

describe('R54 Power: every symbol looked at is stored', () => {
    it('B167: a stock page backfills ten years, stores with origin viewed, and the next day sync-bars updates it', async () => {
        h.plan = 'power';
        const r = await getDailyBarsResult('NVDA', undefined, { viewedBy: 'u1' });
        expect(r).toMatchObject({ stored: true });
        expect(h.fetchHistory).toHaveBeenCalledWith('NVDA', '2016-12-07', false);
        expect(stored('NVDA')).toBe(true);
        expect(h.status.get('NVDA')).toMatchObject({ origin: 'viewed', storedSince: NOW, viewedBy: ['u1'] });

        vi.setSystemTime(NEXT_DAY);
        h.fetchHistory.mockClear();
        const run = await syncStoredBars(NEXT_DAY);
        expect(syncedSymbols()).toEqual(['NVDA']);
        expect(run).toMatchObject({ stored: 1, updated: 1 });
        expect(h.rows.filter((x) => x.symbol === 'NVDA').map((x) => x.date)).toContain('2026-12-08');
    });

    it('a looked-at symbol Tiingo has no bars for leaves the stored set (no cap place, no request every run)', async () => {
        h.plan = 'power';
        h.fetchHistory.mockResolvedValue({ ok: false, error: 'no-data' });
        const r = await getDailyBarsResult('XXXXQ', undefined, { viewedBy: 'u1' });
        expect(r).toBeNull();
        expect(h.status.get('XXXXQ')).toMatchObject({ storedSince: null, origin: null, lastError: 'noData', viewedBy: ['u1'] });
        expect((await getStoreState()).stored.has('XXXXQ')).toBe(false);
        vi.setSystemTime(NEXT_DAY);
        h.fetchHistory.mockClear();
        await syncStoredBars(NEXT_DAY);
        expect(h.fetchHistory).not.toHaveBeenCalled();
    });

    it('a looked-at symbol with bars stays stored after a later failure', async () => {
        h.plan = 'power';
        await getDailyBarsResult('NVDA', undefined, { viewedBy: 'u1' });
        vi.setSystemTime(NEXT_DAY);
        h.fetchHistory.mockResolvedValue({ ok: false, error: 'no-data' });
        await syncStoredBars(NEXT_DAY);
        expect(h.status.get('NVDA')).toMatchObject({ origin: 'viewed', storedSince: NOW });
    });

    it('B168: a viewed symbol nobody has opened for 200 days is still updated', async () => {
        h.plan = 'power';
        const longAgo = new Date(NOW.getTime() - 200 * 86_400_000);
        h.status.set('OLDV', { symbol: 'OLDV', storedSince: longAgo, origin: 'viewed', lastViewedAt: longAgo });
        h.rows = [{ ...bar('2026-12-04'), symbol: 'OLDV' }];
        expect((await getStoreState()).stored.get('OLDV')).toBe('viewed');
        await syncStoredBars(NOW);
        expect(syncedSymbols()).toEqual(['OLDV']);
    });
});

describe('R54 Starter: what the system needs, plus watchlist symbols', () => {
    it('B169: a symbol outside watchlist, holdings and basket is shown but not stored; added to a watchlist it is stored', async () => {
        const r = await getDailyBarsResult('AAPL', undefined, { viewedBy: 'u1' });
        expect(r).toMatchObject({ stored: false });
        expect(stored('AAPL')).toBe(false);
        expect(h.status.get('AAPL')?.storedSince ?? null).toBeNull();
        expect(h.status.get('AAPL')?.lastViewedAt).toEqual(NOW); // noted, record only

        h.watched = watch('AAPL');
        forgetStoredSymbols();
        expect(await getDailyBarsResult('AAPL', undefined, { viewedBy: 'u1' })).toMatchObject({ stored: true });
        expect(stored('AAPL')).toBe(true);
        expect(h.status.get('AAPL')).toMatchObject({ origin: 'watchlist' });
    });

    it('B170: QQQI only in basket and holdings is stored and updated; with 2 required, watchlist #29 waits until a slot frees', async () => {
        h.basket = ['QQQI'];
        h.held = ['QQQI', 'SCHD'];
        const w = Array.from({ length: 29 }, (_, i) => `W${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`);
        h.watched = watch(...w);
        const state = await getStoreState();
        expect(state.stored.get('QQQI')).toBe('held');
        expect(state.stored.size).toBe(30);
        expect(state.overflow).toEqual([w[28]]);
        await syncStoredBars(NOW);
        expect(stored('QQQI')).toBe(true);
        expect(stored(w[28])).toBe(false);

        h.watched = watch(...w.slice(1)); // the first watchlist symbol is removed
        forgetStoredSymbols();
        const after = await getStoreState();
        expect(after.stored.has(w[28])).toBe(true);
        expect(after.overflow).toEqual([]);
        expect(after.paused).toContain(w[0]); // its bars stay, no longer updated
        expect(stored(w[0])).toBe(true);
    });

    it('held and basket symbols are stored even past the cap', async () => {
        h.held = Array.from({ length: 35 }, (_, i) => `H${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`);
        h.watched = watch('VOO');
        const state = await getStoreState();
        expect(state.stored.size).toBe(35);
        expect(state.overflow).toEqual(['VOO']);
    });
});

describe('R54 caps and plan switches', () => {
    it('B171: past the cap a watchlist symbol is added but not stored; Power at its cap does the same for a looked-at symbol', async () => {
        h.caps = { starter: 3, power: 3 };
        h.held = ['QQQI'];
        h.watched = watch('A', 'B', 'C');
        let state = await getStoreState();
        expect([...state.stored.keys()]).toEqual(['QQQI', 'A', 'B']);
        expect(state.overflow).toEqual(['C']);

        h.plan = 'power';
        forgetStoredSymbols();
        state = await getStoreState();
        expect(state.stored.size).toBe(3);
        const r = await getDailyBarsResult('ZZZ', undefined, { viewedBy: 'u1' });
        expect(r).toMatchObject({ stored: false });
        expect(h.status.get('ZZZ')?.storedSince ?? null).toBeNull();
        expect(stored('ZZZ')).toBe(false);
    });

    it('B172: Power -> Starter keeps a viewed symbol\'s bars, paused; Starter -> Power stores only what is looked at from then on', async () => {
        h.plan = 'power';
        await getDailyBarsResult('NVDA', undefined, { viewedBy: 'u1' });
        expect(stored('NVDA')).toBe(true);

        h.plan = 'starter';
        forgetStoredSymbols();
        const state = await getStoreState();
        expect(state.stored.has('NVDA')).toBe(false);
        expect(state.paused).toEqual(['NVDA']);
        vi.setSystemTime(NEXT_DAY);
        h.fetchHistory.mockClear();
        await syncStoredBars(NEXT_DAY);
        expect(syncedSymbols()).not.toContain('NVDA');
        expect(stored('NVDA')).toBe(true);

        // Looked at on Starter: not stored. Then Power: that earlier look doesn't count, the next one does.
        await getDailyBarsResult('AMD', undefined, { viewedBy: 'u1' });
        h.plan = 'power';
        forgetStoredSymbols();
        expect((await getStoreState()).stored.has('AMD')).toBe(false);
        expect((await getStoreState()).stored.has('NVDA')).toBe(true); // back to being updated
        await getDailyBarsResult('AMD', undefined, { viewedBy: 'u1' });
        expect((await getStoreState()).stored.get('AMD')).toBe('viewed');
    });
});

describe('B173 the rule reads the same everywhere', () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
    });

    it('code comments, Profile and the caps state the two rules', () => {
        const head = read('lib/market/daily-bars.ts').slice(0, 2_500);
        expect(head).toContain('every symbol looked at is stored');
        expect(head).toContain('Safety cap 6,000');
        expect(head).toMatch(/holdings and the ETF basket, always/);
        const zh = JSON.parse(read('messages/zh.json')).BrokerConnectionCard;
        expect(zh.storageRule_power).toBe('Power：查过的代码都存，每个交易日收盘后更新');
        expect(zh.storageRule_starter).toContain('持仓和篮子必存，自选的才存');
        expect(STARTER_MAX_STORED).toBe(30);
        expect(POWER_MAX_STORED).toBe(6_000);
    });

    it('Profile and code no longer speak of a tracking list or priorities', () => {
        const zh = read('messages/zh.json');
        expect(zh).not.toMatch(/跟踪清单|优先级/);
        for (const f of [...walk(join(process.cwd(), 'lib')), ...walk(join(process.cwd(), 'components')), ...walk(join(process.cwd(), 'app'))]) {
            expect(readFileSync(f, 'utf8'), f).not.toMatch(/跟踪清单|优先级|pickTracked|getTrackedSymbols/);
        }
    });
});
