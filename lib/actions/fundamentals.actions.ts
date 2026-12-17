import 'server-only';
// Deliberately NOT a 'use server' module: these spend the user's Alpha Vantage quota (25 requests a day), so the
// browser can't call them directly. Only server components import this. Alpha Vantage has three jobs here: ETF
// holdings (ETF_PROFILE, weekly), a stock's annual income statement (daily cache) and, R76, a stock's quarterly
// EPS / revenue / shares for the watch chart's fundamentals layers (weekly, stored in fundamental_series).

import { createHash } from 'node:crypto';
import { getApiKey } from '@/lib/secrets/api-keys';
import { hasFinnhubCompanyData } from '@/lib/markets';
import { markFailure, markSuccess } from '@/lib/market/provider-health';
import {
    ALPHA_VANTAGE_URL,
    alphaVantageError,
    alphaVantageEtfProfile,
    alphaVantageFinancials,
    type EtfProfile,
    type Financials,
    type ProviderError,
} from './fundamentals.helpers';

const FETCH_TIMEOUT_MS = 8000;
// Fundamentals change once a quarter; the free Alpha Vantage key has 25 requests a day, so a symbol is asked about
// at most once a day per key.
const SUCCESS_TTL_MS = 24 * 3600_000;
// How long a failure is remembered before the next try, by kind
const FAILURE_TTL_MS: Record<ProviderError, number> = {
    plan: 24 * 3600_000, // the plan won't change by itself; replacing the key starts over (the cache is per key)
    invalid: 3600_000,
    quota: 3600_000,
    burst: 60_000,
    'no-data': 24 * 3600_000,
    other: 10 * 60_000,
};
const MAX_CACHE_ENTRIES = 1000;
// Alpha Vantage's free key also allows only one request a second
const ALPHA_VANTAGE_SPACING_MS = 1100;

export type Outcome = { ok: true; body: unknown } | { ok: false; error: ProviderError };

// Not the Next data cache: Alpha Vantage answers errors (quota, plan) with HTTP 200, which it would keep for a day.
// Keyed by key fingerprint (8 hex of its SHA-256, never the key) and request, so users don't share failures.
const cache = new Map<string, { outcome: Outcome; until: number }>();
const inFlight = new Map<string, Promise<Outcome>>();

const fingerprint = (apiKey: string) => createHash('sha256').update(apiKey).digest('hex').slice(0, 8);

// longTtlMs replaces the success and no-data TTLs for answers that change slowly (an ETF's holdings: weekly)
function remember(key: string, outcome: Outcome, longTtlMs?: number) {
    cache.delete(key);
    if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
    const long = longTtlMs !== undefined && (outcome.ok || outcome.error === 'no-data');
    const ttl = long ? longTtlMs : outcome.ok ? SUCCESS_TTL_MS : FAILURE_TTL_MS[outcome.error];
    cache.set(key, { outcome, until: Date.now() + ttl });
}

let alphaVantageQueue: Promise<unknown> = Promise.resolve();
// Runs Alpha Vantage requests one after another, a little over a second apart
function spaced<T>(task: () => Promise<T>): Promise<T> {
    const run = alphaVantageQueue.then(task, task);
    alphaVantageQueue = run.catch(() => undefined).then(() => new Promise((resolve) => setTimeout(resolve, ALPHA_VANTAGE_SPACING_MS)));
    return run;
}

// R61: requests this server sent to Alpha Vantage today (New York date), in memory: starts from 0 after a restart.
// The free key allows 25 a day; Profile's "Pull now" shows this count and stops at the cap.
export const ALPHA_VANTAGE_DAILY_CAP = 25;
const nyDate = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
let usedToday = { date: nyDate(), count: 0 };
function countRequest(now = new Date()) {
    const date = nyDate(now);
    if (usedToday.date !== date) usedToday = { date, count: 0 };
    usedToday.count++;
}
export async function alphaVantageUsedToday(now = new Date()): Promise<number> {
    return usedToday.date === nyDate(now) ? usedToday.count : 0;
}

async function request(apiKey: string, fn: string, params: Record<string, string>, timeoutMs = FETCH_TIMEOUT_MS): Promise<Outcome> {
    countRequest();
    // Alpha Vantage only takes the key in the query string, so this URL is never logged
    const url = new URL(ALPHA_VANTAGE_URL);
    url.searchParams.set('function', fn);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    url.searchParams.set('apikey', apiKey);
    const what = `alphavantage ${fn} ${params.symbol ?? ''}`;
    try {
        const response = await fetch(url.toString(), { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
        if (response.status === 401 || response.status === 403) return fail('invalid');
        if (response.status === 429) return fail('quota');
        if (!response.ok) {
            console.error(`[fundamentals] ${what} failed: HTTP ${response.status}`);
            return fail('other');
        }
        const body = await response.json();
        const error = alphaVantageError(body);
        if (error) {
            if (error !== 'no-data') console.warn(`[fundamentals] ${what}: ${error}`);
            return error === 'no-data' ? (markSuccess('alphavantage'), { ok: false, error }) : fail(error);
        }
        markSuccess('alphavantage');
        return { ok: true, body };
    } catch {
        console.error(`[fundamentals] ${what} failed: no answer`);
        return fail('other');
    }
}

function fail(error: ProviderError): Outcome {
    markFailure('alphavantage', error);
    return { ok: false, error };
}

// One cached, de-duplicated request
async function fetchCached(apiKey: string, fn: string, params: Record<string, string>, longTtlMs?: number): Promise<Outcome> {
    const key = `${fingerprint(apiKey)}:${fn}:${new URLSearchParams(params).toString()}`;
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.outcome;
    const pending = inFlight.get(key);
    if (pending) return pending;
    const load = spaced(() => request(apiKey, fn, params)).then((outcome) => {
        remember(key, outcome, longTtlMs);
        return outcome;
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, load);
    return load;
}

// Whether a Financials table could come from a key at all; without one the stock page shows no financials
export async function hasFinancialsSource(): Promise<boolean> {
    return Boolean(await getApiKey('alphavantage'));
}

// Annual income statement, newest year first, from Alpha Vantage INCOME_STATEMENT (cached a day).
export async function getFinancials(symbol: string): Promise<Financials | null> {
    if (!hasFinnhubCompanyData(symbol)) return null;
    const apiKey = await getApiKey('alphavantage');
    if (!apiKey) return null;
    const outcome = await fetchCached(apiKey, 'INCOME_STATEMENT', { symbol: symbol.toUpperCase() });
    return outcome.ok ? alphaVantageFinancials(outcome.body) : null;
}

// An ETF's facts, holdings and sectors move slowly; with 25 Alpha Vantage requests a day, one per fund per week
const ETF_PROFILE_TTL_MS = 7 * 24 * 3600_000;

// Alpha Vantage ETF_PROFILE (free plan): expense ratio, net assets, holdings incl. option legs, sector weights.
// Only call it for symbols known to be ETFs: it answers {} for a stock, which would still spend a request.
export async function getEtfProfile(symbol: string): Promise<EtfProfile | null> {
    if (!hasFinnhubCompanyData(symbol)) return null;
    const alphaVantageKey = await getApiKey('alphavantage');
    if (!alphaVantageKey) return null;
    const outcome = await fetchCached(alphaVantageKey, 'ETF_PROFILE', { symbol: symbol.toUpperCase() }, ETF_PROFILE_TTL_MS);
    return outcome.ok ? alphaVantageEtfProfile(outcome.body) : null;
}

/** R61 "Pull now": ETF_PROFILE again for this ETF, past the 7-day cache (the user's key, else the server's). */
export async function refetchEtfProfile(symbol: string): Promise<'ok' | ProviderError | 'no-key'> {
    if (!hasFinnhubCompanyData(symbol)) return 'no-data';
    const apiKey = await getApiKey('alphavantage');
    if (!apiKey) return 'no-key';
    const params = { symbol: symbol.toUpperCase() };
    cache.delete(`${fingerprint(apiKey)}:ETF_PROFILE:${new URLSearchParams(params).toString()}`);
    const outcome = await fetchCached(apiKey, 'ETF_PROFILE', params, ETF_PROFILE_TTL_MS);
    return outcome.ok ? 'ok' : outcome.error;
}

/** R76: the three quarterly answers a stock's fundamentals layers need (EARNINGS, INCOME_STATEMENT, BALANCE_SHEET),
 *  one after another a second apart. Only lib/fundamentals/store.ts calls it, at most once a week per symbol; it
 *  refuses up front when the three wouldn't fit in today's 25 (so a half-fetched series is rare). */
export type FundamentalBodies = { earnings: unknown; income: unknown; balance: unknown };
export async function fetchFundamentalBodies(symbol: string): Promise<{ ok: true; bodies: FundamentalBodies } | { ok: false; error: ProviderError | 'no-key' }> {
    if (!hasFinnhubCompanyData(symbol)) return { ok: false, error: 'no-data' };
    const apiKey = await getApiKey('alphavantage');
    if (!apiKey) return { ok: false, error: 'no-key' };
    if ((await alphaVantageUsedToday()) + 3 > ALPHA_VANTAGE_DAILY_CAP) return { ok: false, error: 'quota' };
    const params = { symbol: symbol.toUpperCase() };
    // EARNINGS and BALANCE_SHEET are not kept in the memory cache (a week there held a few hundred KB per stock for
    // nothing: fundamental_series keeps the parsed series and is asked first). INCOME_STATEMENT stays cached: the
    // stock page's financials table reads the same answer.
    const earnings = await spaced(() => request(apiKey, 'EARNINGS', params));
    // EARNINGS decides: without it no quarter has a public date
    if (!earnings.ok) return { ok: false, error: earnings.error };
    const [income, balance] = await Promise.all([
        fetchCached(apiKey, 'INCOME_STATEMENT', params),
        spaced(() => request(apiKey, 'BALANCE_SHEET', params)),
    ]);
    return { ok: true, bodies: { earnings: earnings.body, income: income.ok ? income.body : null, balance: balance.ok ? balance.body : null } };
}

// R77: one Alpha Vantage request with the same spacing, daily count and error handling, but kept out of the memory
// cache: the caller keeps only what it needs (INSTITUTIONAL_HOLDINGS answers every 13F filer, about 2 MB for a large
// company) in its own weekly store. null = no Alpha Vantage key.
export async function fetchAlphaVantageUncached(fn: string, params: Record<string, string>, timeoutMs = FETCH_TIMEOUT_MS): Promise<Outcome | null> {
    const apiKey = await getApiKey('alphavantage');
    if (!apiKey) return null;
    // Shares the daily 25 with R76's fundamentals and the rest: past it, no request (company_relations retries in 6 h)
    if ((await alphaVantageUsedToday()) >= ALPHA_VANTAGE_DAILY_CAP) return { ok: false, error: 'quota' };
    return spaced(() => request(apiKey, fn, params, timeoutMs));
}

// Tests only
export async function resetFundamentalsCache() {
    cache.clear();
    inFlight.clear();
    alphaVantageQueue = Promise.resolve();
    usedToday = { date: nyDate(), count: 0 };
}
