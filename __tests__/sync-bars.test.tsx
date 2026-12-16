import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

// R18: the background daily-bar fill. In-memory collections with just the query shapes daily-bars.ts uses.
type Row = { symbol: string; date: string; [k: string]: unknown };
const h = vi.hoisted(() => ({
    rows: [] as Row[],
    status: new Map<string, Record<string, unknown>>(),
    events: [] as Record<string, unknown>[],
    held: [] as string[],
    watched: [] as string[],
    basket: [] as string[],
    fetchHistory: vi.fn(),
    key: 'k',
    plan: 'starter' as 'starter' | 'power',
}));
const sorted = (rows: Row[], dir: 1 | -1) => [...rows].sort((a, b) => (a.date < b.date ? -dir : dir));
vi.mock('@/database/mongoose', () => ({ connectToDatabase: async () => ({}) }));
vi.mock('@/database/models/ledger.model', () => ({ fillModel: () => ({ distinct: async () => h.held }) }));
vi.mock('@/database/models/watchlist.model', () => ({ watchlistModel: () => ({ find: () => ({ lean: async () => h.watched.map((symbol, i) => ({ symbol, addedAt: new Date(i) })) }) }) }));
vi.mock('@/lib/policy-store', () => ({ readPolicySymbols: async () => h.basket }));
vi.mock('@/database/models/market-daily-bar.model', () => ({
    marketDailyBarModel: () => ({
        findOne: (f: { symbol: string }) => ({
            sort: (spec: { date: 1 | -1 }) => ({ lean: async () => sorted(h.rows.filter((r) => r.symbol === f.symbol), spec.date)[0] ?? null }),
        }),
        deleteMany: async (f: { symbol: string }) => { h.rows = h.rows.filter((r) => r.symbol !== f.symbol); },
        bulkWrite: async (ops: { updateOne: { filter: { symbol: string; date: string }; update: { $set: Row } } }[]) => {
            for (const { updateOne: { filter, update } } of ops) {
                h.rows = h.rows.filter((r) => !(r.symbol === filter.symbol && r.date === filter.date));
                h.rows.push({ ...update.$set });
            }
        },
        countDocuments: async (f: { symbol: string }) => h.rows.filter((r) => r.symbol === f.symbol).length,
    }),
}));
vi.mock('@/database/models/market-bar-status.model', () => ({
    marketBarStatusModel: () => ({
        updateOne: async (f: { symbol: string; storedSince?: null }, u: { $set: Record<string, unknown> }) => {
            if (f.storedSince === null && h.status.get(f.symbol)?.storedSince) return;
            h.status.set(f.symbol, { ...h.status.get(f.symbol), ...u.$set });
        },
        // R71: the volume backfill asks which symbols are done; the store-state read passes no symbol list
        find: (f: { symbol?: { $in: string[] } }) => ({ lean: async () => (f?.symbol ? f.symbol.$in.filter((s) => h.status.get(s)?.volumeFilledAt).map((symbol) => ({ symbol })) : []) }),
    }),
}));
vi.mock('@/database/models/provider-event.model', () => ({ providerEventModel: () => ({ create: async (r: Record<string, unknown>) => { h.events.push(r); } }) }));
vi.mock('@/lib/secrets/api-keys', () => ({ getBackgroundTiingoKey: async () => h.key, getBackgroundTiingoCredentials: async () => ({ key: h.key, plan: h.plan ?? 'starter' }) }));
vi.mock('@/lib/market/tiingo', () => ({ fetchTiingoHistory: h.fetchHistory, getUnstoredDailyBars: vi.fn() }));

import { resetDailyBarsState, syncStoredBars, SYNC_MAX_REQUESTS } from '@/lib/market/daily-bars';
import { POST } from '@/app/api/market/sync-bars/route';

const NOW = new Date('2026-12-07T23:00:00Z'); // Monday 18:00 New York: Monday's session is complete
const bar = (date: string) => ({ date, open: 1, high: 1, low: 1, close: 1, adjClose: 1, divCash: 0, splitFactor: 1, source: 'tiingo' as const, fetchedAt: NOW.toISOString() });
const ok = () => ({ ok: true, bars: [bar('2026-12-04'), bar('2026-12-07')] });
const symbolsN = (n: number) => Array.from({ length: n }, (_, i) => `S${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`);

beforeEach(() => {
    resetDailyBarsState();
    h.rows = []; h.status.clear(); h.events = []; h.held = []; h.watched = []; h.basket = [];
    h.fetchHistory.mockReset();
    h.key = 'k';
    h.plan = 'starter';
});
afterEach(() => vi.unstubAllEnvs());

describe('daily-bar fill (R18)', () => {
    it('stores a watchlist-only symbol nobody has opened; the route needs CRON_SECRET (B46)', async () => {
        h.basket = ['QQQI'];
        h.watched = ['VOO'];
        h.rows = [bar('2026-12-07')].map((b) => ({ ...b, symbol: 'QQQI' }));
        h.status.set('QQQI', { volumeFilledAt: NOW }); // R71: its volume is already stored
        h.fetchHistory.mockImplementation(async () => ok());
        const r = await syncStoredBars(NOW);
        expect(h.fetchHistory).toHaveBeenCalledTimes(1); // QQQI is current
        expect(h.fetchHistory.mock.calls[0]).toEqual(['VOO', expect.any(String), true]); // the fill's key path (no session)
        expect(h.rows.filter((x) => x.symbol === 'VOO')).toHaveLength(2);
        expect(r).toMatchObject({ stored: 2, behind: 1, added: 1, failed: 0, remaining: 0, requests: 1 });
        expect(h.events).toEqual([expect.objectContaining({ provider: 'tiingo', job: 'sync-bars', ok: true, added: 1, failed: 0, request: false })]);

        vi.stubEnv('CRON_SECRET', 'a-long-cron-secret-value');
        expect((await POST(new Request('http://x/api/market/sync-bars', { method: 'POST' }))).status).toBe(401);
        expect((await POST(new Request('http://x/api/market/sync-bars', { method: 'POST', headers: { 'x-cron-secret': 'wrong-secret-value-123' } }))).status).toBe(401);
    });

    it('stores watchlist symbols past 30 and fills them in one run when the background key is on Power', async () => {
        h.plan = 'power';
        h.watched = symbolsN(60);
        h.fetchHistory.mockImplementation(async () => ok());
        const r = await syncStoredBars(NOW);
        expect(r).toMatchObject({ stored: 60, behind: 60, added: 60, remaining: 0, requests: 60 });
    });

    it('makes at most 20 requests a run and continues next run; stops when Tiingo\'s budget is spent (B47)', async () => {
        h.watched = symbolsN(25);
        h.fetchHistory.mockImplementation(async () => ok());
        const first = await syncStoredBars(NOW);
        expect(h.fetchHistory).toHaveBeenCalledTimes(SYNC_MAX_REQUESTS);
        expect(first).toMatchObject({ behind: 25, added: 20, remaining: 5, requests: 20 });
        const second = await syncStoredBars(NOW);
        expect(h.fetchHistory).toHaveBeenCalledTimes(25);
        expect(second).toMatchObject({ behind: 5, added: 5, remaining: 0 });

        // the shared 40/h budget runs out after 3 requests: the run stops, and the next one picks up the rest
        resetDailyBarsState();
        h.rows = []; h.status.clear(); h.fetchHistory.mockReset();
        h.watched = symbolsN(6);
        let calls = 0;
        h.fetchHistory.mockImplementation(async () => (++calls > 3 ? { ok: false, error: 'budget' } : ok()));
        const spent = await syncStoredBars(NOW);
        expect(spent).toMatchObject({ added: 3, failed: 0, remaining: 3 });
        expect(calls).toBe(4);
        h.fetchHistory.mockImplementation(async () => ok());
        const next = await syncStoredBars(NOW);
        expect(next).toMatchObject({ behind: 3, added: 3, remaining: 0 });
        expect(h.status.size).toBe(6);
        for (const s of h.status.values()) expect(s.lastError).toBeNull();
    });

    it('remembers why a symbol failed (B48)', async () => {
        h.watched = ['VOO', 'TLT', 'XYZQ'];
        h.fetchHistory.mockImplementation(async (s: string) => (s === 'XYZQ' ? { ok: false, error: 'quota' } : s === 'TLT' ? { ok: false, error: 'other' } : { ok: false, error: 'no-data' }));
        const r = await syncStoredBars(NOW);
        expect(r).toMatchObject({ failed: 3, added: 0 });
        expect(h.status.get('XYZQ')).toMatchObject({ lastError: 'rateLimited', lastErrorAt: NOW });
        expect(h.status.get('TLT')).toMatchObject({ lastError: 'network' });
        expect(h.status.get('VOO')).toMatchObject({ lastError: 'noData' });
        expect(h.events.at(-1)).toMatchObject({ ok: false, failed: 3 });
    });

    it('stops the run at a 429 or a bad key instead of spending the rest of its requests (review)', async () => {
        for (const error of ['quota', 'invalid']) {
            resetDailyBarsState();
            h.rows = []; h.status.clear(); h.fetchHistory.mockReset();
            h.watched = symbolsN(6);
            h.fetchHistory.mockImplementation(async () => ({ ok: false, error }));
            const r = await syncStoredBars(NOW);
            expect(h.fetchHistory).toHaveBeenCalledTimes(1);
            expect(r).toMatchObject({ failed: 1, remaining: 5, requests: 1, stoppedBy: error === 'quota' ? 'rateLimited' : 'invalidKey' });
            expect(Object.values(r.failures)).toEqual([error === 'quota' ? 'rateLimited' : 'invalidKey']);
        }
    });

    it('without any Tiingo key it sends nothing and says so (router run without a session)', async () => {
        h.watched = symbolsN(3);
        h.key = '';
        const r = await syncStoredBars(NOW);
        expect(h.fetchHistory).not.toHaveBeenCalled();
        expect(r).toMatchObject({ requests: 0, remaining: 3, failed: 0, stoppedBy: 'invalidKey' });
    });

    it('a budget refusal takes nothing from the run\'s 20 requests; concurrent runs share one (review)', async () => {
        h.watched = symbolsN(3);
        h.fetchHistory.mockImplementation(async () => ({ ok: false, error: 'budget' }));
        const r = await syncStoredBars(NOW);
        expect(r).toMatchObject({ requests: 0, remaining: 3, stoppedBy: 'budget', failures: {} });

        resetDailyBarsState();
        h.fetchHistory.mockReset();
        h.fetchHistory.mockImplementation(async () => ok());
        const [a, b] = await Promise.all([syncStoredBars(NOW), syncStoredBars(NOW)]);
        expect(a).toBe(b);
        expect(h.fetchHistory).toHaveBeenCalledTimes(3);
    });

    it('shows the reason and time, or "waiting for the next fill" in Profile (B48)', async () => {
        const { default: DataSourcesCard } = await import('@/components/profile/DataSourcesCard');
        const { profileData } = await import('./fixtures/profile-data');
        const messages = JSON.parse(readFileSync(join(process.cwd(), 'messages/zh.json'), 'utf8'));
        const html = renderToString(
            <NextIntlClientProvider locale="zh" messages={messages} timeZone="Asia/Singapore">
                <DataSourcesCard status={profileData.marketData} />
            </NextIntlClientProvider>,
        );
        expect(html).toContain('上次失败：429 请求过多，');
        expect(html).toContain('等待下次补齐');
        expect(html).not.toContain('还没有存储日线'); // only for a symbol asked about with no failure noted
        // R54: the rule in force, the counts, and the stored list with origin and since when
        expect(html).toContain('Starter：持仓和篮子必存，自选的才存（合计最多 30 个），每个交易日收盘后更新');
        expect(html).toContain('已存 19 个代码，今天已更新 13 个');
        // R62: a table row per symbol: symbol, why, since when
        expect(html.replace(/<!-- -->/g, '')).toMatch(/data-symbol="QQQI".*?>篮子<\/td>.*?>2026-12-05<\/td>/);
        const paused = renderToString(
            <NextIntlClientProvider locale="zh" messages={messages} timeZone="Asia/Singapore">
                <DataSourcesCard status={{
                    ...profileData.marketData,
                    storage: { plan: 'power', cap: 2000, stored: 2000, updatedToday: 1990, full: true },
                    bars: {
                        ...profileData.marketData.bars,
                        rows: [
                            { symbol: 'NVDA', state: 'stale', bars: 2500, lastDate: '2026-11-02', lastClose: 1, fetchedAt: '2026-11-03T00:00:00Z', origin: 'viewed', paused: true },
                            { symbol: 'VOO', state: 'memory' },
                        ],
                    },
                }} />
            </NextIntlClientProvider>,
        );
        expect(paused).toContain('Power：查过的代码都存');
        expect(paused).toContain('已达上限（2,000 个）');
        expect(paused).toContain('停更');
        expect(paused).toContain('这个只临时显示、不入库');
    });
});
