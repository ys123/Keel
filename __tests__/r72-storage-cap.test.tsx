import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

// R72 (B251–B254): Tiingo Power's storage cap, the backfill of a large new source and the storage usage line.
type Row = { symbol: string; date: string; [k: string]: unknown };
const h = vi.hoisted(() => ({
    rows: [] as Row[],
    status: new Map<string, Record<string, unknown>>(),
    events: [] as Record<string, unknown>[],
    held: [] as string[],
    watched: [] as string[],
    basket: [] as string[],
    fetchHistory: vi.fn(),
    plan: 'power' as 'starter' | 'power',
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
            for (const { updateOne: { update } } of ops) h.rows.push({ ...update.$set });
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
vi.mock('@/lib/secrets/api-keys', () => ({ getBackgroundTiingoCredentials: async () => ({ key: 'k', plan: h.plan }) }));
vi.mock('@/lib/market/tiingo', () => ({ fetchTiingoHistory: h.fetchHistory, getUnstoredDailyBars: vi.fn() }));

import { pickStored, resetDailyBarsState, syncStoredBars } from '@/lib/market/daily-bars';
import { POWER_MAX_STORED, STARTER_MAX_STORED, powerMaxStored, tiingoLimits } from '@/lib/tiingo-plan';

const NOW = new Date('2026-12-07T23:00:00Z');
const bar = (date: string) => ({ date, open: 1, high: 1, low: 1, close: 1, adjClose: 1, divCash: 0, splitFactor: 1, source: 'tiingo' as const, fetchedAt: NOW.toISOString() });
const symbolsN = (n: number) => Array.from({ length: n }, (_, i) => `S${String.fromCharCode(65 + Math.floor(i / 676))}${String.fromCharCode(65 + (Math.floor(i / 26) % 26))}${String.fromCharCode(65 + (i % 26))}`);

beforeEach(() => {
    resetDailyBarsState();
    h.rows = []; h.status.clear(); h.events = []; h.held = []; h.watched = []; h.basket = [];
    h.fetchHistory.mockReset();
    h.plan = 'power';
});
afterEach(() => vi.unstubAllEnvs());

describe('B251 Power cap', () => {
    it('defaults to 6,000; TIINGO_MAX_STORED overrides it within 30–20,000', () => {
        expect(POWER_MAX_STORED).toBe(6_000);
        expect(tiingoLimits('power').maxStored).toBe(6_000);
        expect(tiingoLimits('power').syncMaxRequests).toBe(6_000);
        vi.stubEnv('TIINGO_MAX_STORED', '10000');
        expect(tiingoLimits('power')).toMatchObject({ maxStored: 10_000, syncMaxRequests: 10_000, hourly: 8_000, daily: 80_000 });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.stubEnv('TIINGO_MAX_STORED', '5');
        expect(tiingoLimits('power').maxStored).toBe(30);
        vi.stubEnv('TIINGO_MAX_STORED', '99999');
        expect(tiingoLimits('power').maxStored).toBe(20_000);
        expect(warn).toHaveBeenCalledTimes(2);
        expect(powerMaxStored('abc')).toBe(6_000);
        expect(powerMaxStored(' 7,500 ')).toBe(7_500);
        warn.mockRestore();
    });
});

describe('B252 Starter unchanged', () => {
    it('30 symbols, held and basket first; TIINGO_MAX_STORED does nothing on Starter', () => {
        vi.stubEnv('TIINGO_MAX_STORED', '10000');
        expect(tiingoLimits('starter')).toMatchObject({ maxStored: STARTER_MAX_STORED, syncMaxRequests: 20, hourly: 40, daily: 200 });
        const pick = pickStored('starter', { held: ['AAA'], basket: ['QQQI'], watched: symbolsN(40), storedBefore: ['ZZZ'] });
        expect(pick.stored.size).toBe(30);
        expect([...pick.stored.keys()].slice(0, 2)).toEqual(['AAA', 'QQQI']);
        expect(pick.overflow).toHaveLength(12);
        expect(pick.stored.has('ZZZ')).toBe(false);
    });
});

describe('B253 a large new source fills in one run, within the hourly cap, losing nothing', () => {
    it('1,800 new symbols: one run stores all of them', async () => {
        h.watched = symbolsN(1_800);
        h.fetchHistory.mockImplementation(async () => ({ ok: true, bars: [bar('2026-12-04'), bar('2026-12-07')] }));
        const r = await syncStoredBars(NOW);
        expect(r).toMatchObject({ stored: 1_800, behind: 1_800, added: 1_800, remaining: 0, requests: 1_800, failed: 0 });
        expect(new Set(h.rows.map((x) => x.symbol)).size).toBe(1_800);
    });

    it('when the hourly cap runs out mid-run, the rest wait for the next run and every symbol ends up stored', async () => {
        h.watched = symbolsN(1_800);
        let left = 700; // what is left of this hour's 8,000
        h.fetchHistory.mockImplementation(async () => (left-- > 0 ? { ok: true, bars: [bar('2026-12-07')] } : { ok: false, error: 'budget' }));
        const first = await syncStoredBars(NOW);
        expect(first.stoppedBy).toBe('budget');
        expect(first.added).toBe(700);
        expect(first.remaining).toBe(1_100);
        left = 8_000; // the next hour
        const second = await syncStoredBars(NOW);
        expect(second).toMatchObject({ behind: 1_100, added: 1_100, remaining: 0 });
        expect(new Set(h.rows.map((x) => x.symbol)).size).toBe(1_800);
    });
});

describe('B254 storage usage', () => {
    const messages = JSON.parse(readFileSync(join(process.cwd(), 'messages/zh.json'), 'utf8'));
    const render = async (usage: { docs: number; storageBytes: number; indexBytes: number; warn: boolean; at: string } | null) => {
        const { default: DataSourcesCard } = await import('@/components/profile/DataSourcesCard');
        const { profileData } = await import('./fixtures/profile-data');
        return renderToString(
            <NextIntlClientProvider locale="zh" messages={messages} timeZone="Asia/Singapore">
                <DataSourcesCard status={{ ...profileData.marketData, usage }} />
            </NextIntlClientProvider>,
        ).replace(/<!-- -->/g, '');
    };

    it('shows the rows and sizes; above 3 GB a warning in the warn colour', async () => {
        const small = await render({ docs: 1_234_567, storageBytes: 300 * 1024 ** 2, indexBytes: 40 * 1024 ** 2, warn: false, at: NOW.toISOString() });
        expect(small).toContain('存储占用：日线 1,234,567 行 · 数据 300.0 MB · 索引 40.0 MB');
        expect(small).not.toContain('检查路由器磁盘剩余空间');
        const big = await render({ docs: 15_000_000, storageBytes: 3.2 * 1024 ** 3, indexBytes: 0.4 * 1024 ** 3, warn: true, at: NOW.toISOString() });
        expect(big).toMatch(/class="[^"]*text-warn[^"]*" data-testid="storage-usage"/);
        expect(big).toContain('检查路由器磁盘剩余空间');
        expect(await render(null)).not.toContain('storage-usage');
    });

    it('the warning threshold is 3 GB of data plus indexes', async () => {
        vi.resetModules();
        vi.doMock('@/database/mongoose', () => ({
            connectToDatabase: async () => ({ connection: { db: { stats: async () => ({ storageSize: 2.9 * 1024 ** 3, indexSize: 0.2 * 1024 ** 3 }) } } }),
        }));
        vi.doMock('@/database/models/market-daily-bar.model', () => ({ marketDailyBarModel: () => ({ estimatedDocumentCount: async () => 42 }) }));
        const { getStorageUsage, resetStorageUsage } = await import('@/lib/market/data-status');
        resetStorageUsage();
        expect(await getStorageUsage()).toMatchObject({ docs: 42, warn: true });
        vi.doUnmock('@/database/mongoose');
        vi.doUnmock('@/database/models/market-daily-bar.model');
    });
});
