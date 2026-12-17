// R62 (B233–B236): Profile's stored daily bars a page at a time, against a real MongoDB seeded with 2,000 stored
// symbols (Power's cap). Counts come from one read of market_bar_status; only the open page reads bars.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('@/lib/secrets/api-keys', () => ({
    getBackgroundTiingoCredentials: async () => ({ key: 'k', plan: 'power' }),
    getTiingoCredentials: async () => ({ key: 'k', plan: 'power' }),
    tiingoCredentialsFor: async () => ({ key: 'k', plan: 'power' }),
    readStoredKey: async () => ({ state: 'none' }),
    envApiKey: () => '',
}));
vi.mock('@/lib/policy-store', () => ({ readPolicySymbols: async () => ['QQQI'] }));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserIdForRead: async () => 'u1' }));

import mongoose from 'mongoose';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { fillModel } from '@/database/models/ledger.model';
import { watchlistModel } from '@/database/models/watchlist.model';
import { marketBarStatusModel } from '@/database/models/market-bar-status.model';
import { marketDailyBarModel } from '@/database/models/market-daily-bar.model';
import { lastCompleteSession } from '@/lib/market/freshness';
import { addDays } from '@/lib/nyse-calendar';
import { listStoredSymbolsFor, BARS_PAGE_SIZE } from '@/lib/market/stored-symbols';
import { getMarketDataStatus } from '@/lib/market/data-status';
import { resetDailyBarsState } from '@/lib/market/daily-bars';
import { listStoredSymbols } from '@/lib/actions/stored-symbols.actions';
import DataSourcesCard from '@/components/profile/DataSourcesCard';

const day = lastCompleteSession();
const sym = (i: number) => `S${String(i).padStart(4, '0')}`;
const VIEWED = 1990;
const HELD = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'META'];
const WATCH = ['AAPL', 'AMZN', 'GOOGL', 'JEPQ', 'SCHD']; // AAPL is also held: counted once, as held
// Problems among the viewed: 10 stale, 5 whose last request failed, 3 never filled
const STALE = new Set(Array.from({ length: 10 }, (_, k) => sym(100 + k)));
const FAILED = new Set(Array.from({ length: 5 }, (_, k) => sym(500 + k)));
const EMPTY = new Set(Array.from({ length: 3 }, (_, k) => sym(1500 + k)));

beforeAll(async () => {
    // R72 raised Power's default cap to 6,000; these 2,000 symbols fill a cap set to 2,000 in .env
    vi.stubEnv('TIINGO_MAX_STORED', '2000');
    await startMemoryDb();
    await clearMemoryDb();
    const db = mongoose;
    const now = new Date();
    const since = new Date(Date.now() - 86_400_000 * 30);
    await fillModel(db).insertMany(HELD.map((symbol, k) => ({
        userId: 'u1', account: 'schwab', postedDate: day, effectiveDate: day, amountCents: -100, sourceRef: `r${k}`, source: 'manual', symbol, qty: 1, price: 1,
    })));
    await watchlistModel(db).insertMany(WATCH.map((symbol, k) => ({ userId: 'u1', symbol, company: symbol, addedAt: new Date(Date.now() - k * 1000) })));
    const all = [...HELD, 'QQQI', ...WATCH.filter((s) => !HELD.includes(s)), ...Array.from({ length: VIEWED }, (_, i) => sym(i))];
    const status = all.map((symbol) => ({
        symbol,
        storedSince: since,
        origin: symbol.startsWith('S') && /^S\d{4}$/.test(symbol) ? 'viewed' : HELD.includes(symbol) ? 'held' : symbol === 'QQQI' ? 'basket' : 'watchlist',
        viewedBy: /^S\d{4}$/.test(symbol) ? ['u1'] : undefined,
        lastAttemptAt: now,
        lastSuccessAt: FAILED.has(symbol) ? since : now,
        ...(FAILED.has(symbol) ? { lastError: 'rateLimited', lastErrorAt: now } : {}),
        lastDate: EMPTY.has(symbol) ? null : STALE.has(symbol) ? addDays(day, -30) : day,
    }));
    // Another account looked at one more: it must not show up for u1
    status.push({ symbol: 'ZZZZ', storedSince: since, origin: 'viewed', viewedBy: ['u2'], lastAttemptAt: now, lastSuccessAt: now, lastDate: day });
    await marketBarStatusModel(db).insertMany(status);
    const bars = [];
    for (const s of all) {
        if (EMPTY.has(s)) continue;
        const last = STALE.has(s) ? addDays(day, -30) : day;
        for (let k = 2; k >= 0; k--) bars.push({ symbol: s, date: addDays(last, -k), open: 10, high: 11, low: 9, close: 10 + k, adjClose: 10, volume: 1, divCash: 0, splitFactor: 1, source: 'tiingo', fetchedAt: now });
    }
    await marketDailyBarModel(db).insertMany(bars);
    resetDailyBarsState();
}, 120_000);
afterAll(stopMemoryDb);

describe('stored daily bars, a page at a time (R62)', () => {
    it('B233: first page 20 rows; pages, search and filters return the right symbols', async () => {
        const p1 = (await listStoredSymbolsFor('u1')).page;
        expect(p1.rows).toHaveLength(BARS_PAGE_SIZE);
        expect(p1.total).toBe(2000);
        expect(p1.pages).toBe(100);
        const p2 = (await listStoredSymbolsFor('u1', { page: 2 })).page;
        expect(p2.rows).toHaveLength(20);
        expect(p2.rows.map((r) => r.symbol)).not.toContain(p1.rows[0].symbol);
        const last = (await listStoredSymbolsFor('u1', { page: 999 })).page;
        expect(last.page).toBe(100);
        const found = (await listStoredSymbolsFor('u1', { q: 's012' })).page;
        expect(found.rows.map((r) => r.symbol)).toEqual(Array.from({ length: 10 }, (_, k) => sym(120 + k)));
        const held = (await listStoredSymbolsFor('u1', { filter: 'held' })).page;
        expect(held.rows.map((r) => r.symbol)).toEqual([...HELD].sort());
        const watch = (await listStoredSymbolsFor('u1', { filter: 'watchlist' })).page;
        expect(watch.rows.map((r) => r.symbol)).toEqual(['AMZN', 'GOOGL', 'JEPQ', 'SCHD']);
        const bogus = (await listStoredSymbolsFor('u1', { filter: 'drop table', q: '<script>' })).page;
        expect(bogus.filter).toBe('all');
        expect(bogus.q).toBe('SCRIPT');
        // Another account's symbol never shows
        expect((await listStoredSymbolsFor('u1', { q: 'ZZZZ' })).page.total).toBe(0);
    });

    it('B234: counts match the store; a symbol held and watched counts once, as held', async () => {
        const p = (await listStoredSymbolsFor('u1')).page;
        expect(p.counts).toEqual({ all: 2000, held: 5, basket: 1, watchlist: 4, viewed: VIEWED, paused: 0, problems: 18, memory: 0 });
        expect(p.live).toBe(2000);
        expect(p.updated).toBe(2000 - 10 - 3);
    });

    it('B235: failed, stale and empty symbols lead the first page', async () => {
        const p = (await listStoredSymbolsFor('u1')).page;
        const problems = [...STALE, ...FAILED, ...EMPTY].sort();
        expect(p.rows.slice(0, 18).map((r) => r.symbol)).toEqual(problems);
        const states = Object.fromEntries(p.rows.slice(0, 18).map((r) => [r.symbol, r.state === 'memory' ? 'memory' : r.failure ? 'failed' : r.state]));
        expect(states[sym(100)]).toBe('stale');
        expect(states[sym(500)]).toBe('failed');
        expect(states[sym(1500)]).toBe('empty');
        const only = (await listStoredSymbolsFor('u1', { filter: 'problems' })).page;
        expect(only.total).toBe(18);
    });

    it('the action returns the page and nothing secret', async () => {
        const r = await listStoredSymbols({ filter: 'problems', page: 1 });
        expect(r.ok).toBe(true);
        const json = JSON.stringify(r);
        expect(json).not.toMatch(/key|token|cipher/i);
        expect(json).not.toContain('"state":{'); // the store state stays on the server
    });

    it('B236: data sources tab server render with 2,000 symbols under 500 ms', async () => {
        const messages = JSON.parse(readFileSync(join(process.cwd(), 'messages/zh.json'), 'utf8'));
        const times: number[] = [];
        let html = '';
        for (let k = 0; k < 3; k++) {
            resetDailyBarsState(); // no cached stored set: the cold path every 10 minutes
            const t0 = performance.now();
            const status = await getMarketDataStatus('u1');
            html = renderToString(
                <NextIntlClientProvider locale="zh" messages={messages} timeZone="Asia/Singapore">
                    <DataSourcesCard status={status} />
                </NextIntlClientProvider>,
            );
            times.push(performance.now() - t0);
        }
        console.log(`[R62] data sources tab, 2,000 stored symbols: ${times.map((t) => t.toFixed(0)).join(' / ')} ms (cold stored set each run)`);
        expect(Math.min(...times)).toBeLessThan(500);
        expect((html.match(/<tr data-symbol=/g) ?? []).length).toBe(20);
        expect(html).toContain('1987/2000 今天已更新');
        expect(html).toContain('已达上限');
    }, 60_000);
});
