import { DEFAULT_POLICY } from '@/lib/policy';
import type { ProfileData } from '@/components/profile/ProfileSections';
import type { StoredSymbolsPage, SymbolDataStatus } from '@/lib/market/data-status';

// A full Profile as the user had it on 2026-12-06 (R16): IBKR connected, 19 stored symbols with 6 without bars yet,
// one saved policy version, email + password sign-in.
const EMPTY = ['IEF', 'QQQ', 'SCHD', 'TLT', 'VGT', 'VOO'];
const OK = ['AAPL', 'AMZN', 'GOOGL', 'JEPI', 'JEPQ', 'META', 'MSFT', 'NVDA', 'QQQI', 'SPY', 'TSLA', 'VTI', 'XLK'];
// Never requested (R18 shows "waiting for the next fill"), except SCHD, whose last request got a 429
export const symbols: SymbolDataStatus[] = [...OK, ...EMPTY].sort().map((symbol): SymbolDataStatus => EMPTY.includes(symbol)
    ? symbol === 'SCHD'
        ? { symbol, state: 'empty', requested: true, failure: { reason: 'rateLimited', at: '2026-12-05T22:00:00Z' } }
        : { symbol, state: 'empty', requested: false }
    : { symbol, state: 'ok', bars: 85, lastDate: '2026-12-04', lastClose: 52.31, fetchedAt: '2026-12-05T01:00:00Z', origin: symbol === 'QQQI' ? 'basket' : 'watchlist', storedSince: '2026-12-05' });

// R62: the first page as Profile gets it (problems first, then by symbol)
const problem = (s: SymbolDataStatus) => s.state === 'empty' || s.state === 'stale' || ('failure' in s && !!s.failure);
export const barsPage: StoredSymbolsPage = {
    q: '', filter: 'all', page: 1, pages: 1, total: symbols.length,
    rows: [...symbols].sort((a, b) => Number(problem(b)) - Number(problem(a)) || a.symbol.localeCompare(b.symbol)),
    counts: { all: 19, held: 0, basket: 1, watchlist: 12, viewed: 0, paused: 0, problems: 6, memory: 0 },
    live: 19, updated: 13,
};

const at = '2026-12-05T01:00:00.000Z';
export const profileData: ProfileData = {
    linked: ['credential'],
    policy: {
        versions: [{ version: 1, settings: DEFAULT_POLICY, reason: 'start', createdAt: at, effectiveAt: at }],
        current: { version: 1, settings: DEFAULT_POLICY, reason: 'start', createdAt: at, effectiveAt: at },
        pending: [],
    },
    funding: { schedule: [], current: 8, next: 8, nextFrom: null },
    withholding: 0.3,
    stockPlans: [],
    closures: ['2026-12-24'],
    portfolios: [],
    ledger: { lastImportAt: at, reconciled: true },
    schwab: { state: 'empty' },
    ibkr: {
        connected: true, unreadable: false, last4: 'ab12', queryId: '1234567', expiresOn: '2027-12-01',
        token: { state: 'ok', daysLeft: 361 }, lastSyncAt: at, lastSyncOk: true, lastAdded: 3, paused: [], canSave: true,
    },
    apiKeys: {
        providers: [{ provider: 'tiingo', source: 'user', last4: 'wxyz', updatedAt: at }, { provider: 'alphavantage', source: 'user', last4: 'qrst', updatedAt: at }, { provider: 'finnhub', source: 'server' }],
        canSave: true,
    },
    marketData: {
        checkedAt: at, expected: '2026-12-04', bars: barsPage, lastFillRunAt: at, usage: null,
        storage: { plan: 'starter', cap: 30, stored: 19, updatedToday: 13, full: false },
        health: {
            tiingo: { lastSuccessAt: at, lastFailureAt: null, lastError: null },
            finnhub: { lastSuccessAt: at, lastFailureAt: null, lastError: null },
            alphavantage: { lastSuccessAt: null, lastFailureAt: null, lastError: null },
        },
        tiingoUsage: { hour: 0, day: 13, hourlyBudget: 40, dailyBudget: 200, plan: 'starter' },
        keys: { tiingo: 'user', alphavantage: 'user', finnhub: 'server' },
    },
    focusMode: false,
    focusHidesMarket: false,
    secEmail: 'me@example.com',
    timeZone: { saved: 'Asia/Singapore', fallback: 'UTC' },
    audit: [
        { target: 'ibkr', op: 'save', result: 'ok', last4: '7f3a', at: '2026-12-09T01:00:00.000Z' },
        { target: 'tiingo', op: 'test', result: 'ok', last4: '91bc', at: '2026-12-08T01:00:00.000Z' },
    ],
};
