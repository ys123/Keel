import 'server-only';
// Tiingo requests, with the key from Profile -> API keys (else TIINGO_API_KEY). The key travels in the
// Authorization header and is never logged; cache entries are keyed by an 8-hex fingerprint of it.
//
// Starter (free) allows 50 requests an hour and 1,000 a day. Daily bars are stored in Mongo (market_daily_bars,
// lib/market/daily-bars.ts), so after a symbol's ten-year backfill each trading day costs one small request; the
// server caps itself at 40 an hour and 200 a day (acceptance A4) so a bug or a restart loop can't spend the plan.
// A key marked Power (Profile → API keys, or TIINGO_PLAN for the .env key) gets the Power caps in lib/tiingo-plan.ts.
// The count is one for the whole server; each request is checked against the caps of the key that makes it.

import { createHash } from 'node:crypto';
import type { DailyBar } from '@/lib/market/daily-bars';
import { getBackgroundTiingoCredentials, getTiingoCredentials } from '@/lib/secrets/api-keys';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { MARKUP_HISTORY_DAYS } from '@/lib/order-calc';
import { DEFAULT_TIINGO_PLAN, INTRADAY_TTL_MS, tiingoLimits, type TiingoPlan } from '@/lib/tiingo-plan';
import { markFailure, markSuccess, storedRequestTimes } from '@/lib/market/provider-health';
import { intradayFromIex, type IntradayBar } from '@/lib/chart/intraday';
import {
    TIINGO_URL,
    barsFromTiingo,
    payoutsFromTiingo,
    quotesFromTiingoIex,
    tiingoError,
    tiingoTicker,
    type QuoteLike,
    type TiingoError,
    type TiingoPayout,
} from '@/lib/tiingo';

const FETCH_TIMEOUT_MS = 6000;
// Starter's caps; a Power key's are in lib/tiingo-plan.ts
export const HOURLY_BUDGET = tiingoLimits('starter').hourly;
export const DAILY_BUDGET = tiingoLimits('starter').daily;
const MAX_CACHE_ENTRIES = 500;

// Bars for a symbol outside the stored set (R54: on Starter, not held, in the basket or stored from a watchlist) aren't stored; they are
// kept in memory for six hours instead.
const EOD_TTL_MS = 6 * 3600_000;
const IEX_TTL_MS = 10 * 60_000;
const FAILURE_TTL_MS: Record<TiingoError | 'budget', number> = {
    invalid: 3600_000,
    quota: 3600_000,
    'no-data': 24 * 3600_000,
    other: 10 * 60_000,
    budget: 5 * 60_000,
};

type Outcome = { ok: true; body: unknown } | { ok: false; error: TiingoError | 'budget' };

const cache = new Map<string, { outcome: Outcome; until: number }>();
const inFlight = new Map<string, Promise<Outcome>>();
let spent: number[] = []; // request times in ms, the last 24 hours

const fingerprint = (apiKey: string) => createHash('sha256').update(apiKey).digest('hex').slice(0, 8);

// After a restart the budget continues from the requests stored in provider_events (R3), read once, before the first
// request (and before Profile shows the counts). Requests made before it finishes are kept as well.
let restored: Promise<void> | null = null;
export function restoreTiingoBudget(): Promise<void> {
    restored ??= storedRequestTimes('tiingo', 24 * 3600_000).then((times) => {
        const mine = new Set(spent);
        spent = [...times.filter((t) => !mine.has(t)), ...spent].sort((a, b) => a - b);
    });
    return restored;
}

/** One REST request outside get() (Profile's connection test, R13): takes from the same budget; null when spent. */
export async function reserveTiingoRequest(plan: TiingoPlan = DEFAULT_TIINGO_PLAN): Promise<Date | null> {
    await restoreTiingoBudget();
    const now = Date.now();
    return takeBudget(plan, now) ? new Date(now) : null;
}

function takeBudget(plan: TiingoPlan, now = Date.now()): boolean {
    const { hourly, daily } = tiingoLimits(plan);
    spent = spent.filter((t) => t > now - 24 * 3600_000);
    const lastHour = spent.filter((t) => t > now - 3600_000).length;
    if (lastHour >= hourly || spent.length >= daily) return false;
    spent.push(now);
    return true;
}

function remember(key: string, outcome: Outcome, ttlMs: number) {
    cache.delete(key);
    if (outcome.ok && ttlMs <= 0) return; // stored by the caller instead
    if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(key, { outcome, until: Date.now() + (outcome.ok ? ttlMs : FAILURE_TTL_MS[outcome.error]) });
}

async function request(apiKey: string, plan: TiingoPlan, url: string): Promise<Outcome> {
    await restoreTiingoBudget();
    const now = Date.now();
    if (!takeBudget(plan, now)) return { ok: false, error: 'budget' };
    // Stored at the time the budget was taken, so a restart rebuilds the same count
    const mark = { request: true, at: new Date(now) };
    try {
        const res = await fetch(url, {
            headers: { Authorization: `Token ${apiKey}`, 'Content-Type': 'application/json' },
            cache: 'no-store',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        const body = await res.json().catch(() => null);
        const error = tiingoError(res.status, body);
        if (error) {
            console.warn(`[tiingo] ${new URL(url).pathname} failed status=${res.status} error=${error}`);
            // An unknown ticker is an answer, not an outage
            if (error === 'no-data') markSuccess('tiingo', mark);
            else markFailure('tiingo', error, mark);
            return { ok: false, error };
        }
        markSuccess('tiingo', mark);
        return { ok: true, body };
    } catch (e) {
        console.warn(`[tiingo] ${new URL(url).pathname} unreachable: ${e instanceof Error ? e.message : e}`);
        markFailure('tiingo', 'unreachable', mark);
        return { ok: false, error: 'other' };
    }
}

// One cached, de-duplicated GET. Nothing without a key.
async function get(path: string, params: Record<string, string>, ttl: number | ((plan: TiingoPlan) => number), background = false): Promise<Outcome> {
    const { key: apiKey, plan } = background ? await getBackgroundTiingoCredentials() : await getTiingoCredentials();
    if (!apiKey) return { ok: false, error: 'invalid' };
    const ttlMs = typeof ttl === 'function' ? ttl(plan) : ttl;
    const url = new URL(`${TIINGO_URL}${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    // A plan-dependent lifetime goes in the key, so switching Starter to Power in Profile takes effect at once instead
    // of after the old (15-minute) entry runs out
    const key = `${fingerprint(apiKey)}:${ttlMs}:${typeof ttl === 'function' ? `${plan}:` : ''}${url.pathname}${url.search}`;
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.outcome;
    const pending = inFlight.get(key);
    if (pending) return pending;
    const load = request(apiKey, plan, url.toString())
        .then((outcome) => {
            remember(key, outcome, ttlMs);
            return outcome;
        })
        .finally(() => inFlight.delete(key));
    inFlight.set(key, load);
    return load;
}

const isoDaysAgo = (days: number, now = new Date()) => new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);

export type TiingoHistory = { ok: true; bars: DailyBar[] } | { ok: false; error: TiingoError | 'budget' };

// Daily rows from startDate (YYYY-MM-DD) to today, oldest first, uncached: the caller stores them. One request.
// `background`: the cron-authorized fill (R18), which has no session; see getBackgroundTiingoKey.
export async function fetchTiingoHistory(symbol: string, startDate: string, background = false): Promise<TiingoHistory> {
    const ticker = tiingoTicker(symbol);
    if (!ticker) return { ok: false, error: 'no-data' };
    const outcome = await get(`/tiingo/daily/${encodeURIComponent(ticker)}/prices`, { startDate }, 0, background);
    if (!outcome.ok) return outcome;
    const bars = barsFromTiingo(outcome.body);
    return bars ? { ok: true, bars } : { ok: false, error: 'other' };
}

// Bars for a symbol that isn't stored, cached six hours (the start date is rounded to the day, so the cache key holds
// all day). Long enough for the limit markup's window (R55: MARKUP_WINDOW gaps, about two years; it was 400 days, so a
// stock outside the stored set got a markup from ~275 gaps instead of 500). Still one request. null = no key, no data
// or Tiingo unreachable.
const UNSTORED_DAYS = Math.max(400, MARKUP_HISTORY_DAYS);
export async function getUnstoredDailyBars(symbol: string): Promise<DailyBar[] | null> {
    const ticker = tiingoTicker(symbol);
    if (!ticker) return null;
    const outcome = await get(`/tiingo/daily/${encodeURIComponent(ticker)}/prices`, { startDate: isoDaysAgo(UNSTORED_DAYS) }, EOD_TTL_MS);
    const bars = outcome.ok ? barsFromTiingo(outcome.body) : null;
    return bars?.length ? bars : null;
}

// R57: ten years of bars for a symbol that isn't stored, for the pre-add check. One request, kept in memory six hours
// and never written (Starter outside the stored set); once the ETF joins the basket R54 stores it.
export async function getUnstoredLongBars(symbol: string): Promise<DailyBar[] | null> {
    const ticker = tiingoTicker(symbol);
    if (!ticker) return null;
    const outcome = await get(`/tiingo/daily/${encodeURIComponent(ticker)}/prices`, { startDate: isoDaysAgo(10 * 366) }, EOD_TTL_MS);
    const bars = outcome.ok ? barsFromTiingo(outcome.body) : null;
    return bars?.length ? bars : null;
}

// Requests made in the last hour and the last 24 hours, against the caps of `plan`.
export function getTiingoUsage(now = Date.now(), plan: TiingoPlan = DEFAULT_TIINGO_PLAN) {
    const day = spent.filter((t) => t > now - 24 * 3600_000).length;
    const hour = spent.filter((t) => t > now - 3600_000).length;
    const { hourly, daily } = tiingoLimits(plan);
    return { hour, day, hourlyBudget: hourly, dailyBudget: daily, plan };
}

// Five years of ex-dates and cash amounts, newest first, for a dividend history card. The daily rows carry each
// distribution on its ex-date; there are no pay dates. Cached six hours: dividends are declared weeks ahead.
export async function getTiingoDividends(symbol: string): Promise<{ price: number | null; payouts: TiingoPayout[] } | null> {
    const ticker = tiingoTicker(symbol);
    if (!ticker) return null;
    const outcome = await get(`/tiingo/daily/${encodeURIComponent(ticker)}/prices`, { startDate: isoDaysAgo(5 * 366) }, 6 * 3600_000);
    if (!outcome.ok) return null;
    const payouts = payoutsFromTiingo(outcome.body);
    const price = barsFromTiingo(outcome.body)?.at(-1)?.close ?? null;
    return payouts ? { price, payouts } : null;
}

// IEX quotes (15 minutes delayed or Tiingo's own last price), for symbols Finnhub couldn't price. One request for
// the whole list, cached ten minutes per list. Keyed by the symbols passed in; missing ones had no quote.
export async function getTiingoQuotes(symbols: string[]): Promise<Record<string, QuoteLike>> {
    const usable = [...new Set(symbols.filter((s) => tiingoTicker(s)))].sort();
    if (!usable.length) return {};
    const tickers = usable.map((s) => tiingoTicker(s)!.toLowerCase()).join(',');
    const outcome = await get('/iex/', { tickers }, IEX_TTL_MS);
    return outcome.ok ? quotesFromTiingoIex(outcome.body, usable) : {};
}

// R30: the one-day view's five-minute bars from IEX, New York day `day`, regular hours. Power: cached 60 seconds.
// Starter (the user's rule, 2026-12-09: Starter may use Tiingo too): cached 15 minutes, so a day of watching stays
// well inside 40 requests an hour; the live price from the stream fills the gap. null without data, key or budget.
export { INTRADAY_TTL_MS };
export async function getTiingoIntraday(symbol: string, day: string): Promise<{ bars: IntradayBar[]; plan: TiingoPlan } | null> {
    const ticker = tiingoTicker(symbol);
    if (!ticker) return null;
    const { plan } = await getTiingoCredentials(); // the same cached read get() makes
    const outcome = await get(`/iex/${encodeURIComponent(ticker.toLowerCase())}/prices`,
        { startDate: day, resampleFreq: '5min', columns: 'open,high,low,close' }, (p) => INTRADAY_TTL_MS[p]);
    if (!outcome.ok) return null;
    return { bars: intradayFromIex(outcome.body, day), plan };
}

// A same-day daily row may already report an ex-date or split. Only use those fields, never
// the provisional close or volume. The shared budget and cache also apply to this optional lookup.
export async function watchAdjustment(symbol: string, day: string, ttlMs = 3600_000) {
    const ticker = tiingoTicker(symbol);
    if (!ticker) return undefined;
    const got = await get(`/tiingo/daily/${encodeURIComponent(ticker)}/prices`, { startDate: day, endDate: day }, ttlMs);
    if (!got.ok || !Array.isArray(got.body)) return undefined;
    const row = got.body.find(r => typeof r?.date === 'string' && r.date.slice(0, 10) === day);
    if (!Number.isFinite(row?.divCash) || row.divCash < 0 || !Number.isFinite(row.splitFactor) || row.splitFactor <= 0) return undefined;
    return { day, dividend: Number(row.divCash), split: Number(row.splitFactor) };
}

// R56: one finished day's IEX 5-minute bars with volume, for the fill quality's IEX average (Power only: the caller
// checks the plan first). Used once and never stored; only the average is. The one-day chart's parser
// (lib/chart/intraday.ts) still keeps no volume (B92/B276: IEX is one exchange, its volume a small slice of the
// market's), so this reads the rows itself: the New York day's bars with a positive volume. Daily bars carry the whole
// market's volume and store it (R71, market_daily_bars.volume/adjVolume); those feed the daily/weekly/monthly charts.
export type IexVolumeBar = { high: number; low: number; close: number; volume: number };
export async function getTiingoIexDay(symbol: string, day: string): Promise<IexVolumeBar[] | null> {
    const ticker = tiingoTicker(symbol);
    if (!ticker) return null;
    const outcome = await get(`/iex/${encodeURIComponent(ticker.toLowerCase())}/prices`,
        { startDate: day, endDate: day, resampleFreq: '5min', columns: 'open,high,low,close,volume' }, (p) => INTRADAY_TTL_MS[p]);
    if (!outcome.ok || !Array.isArray(outcome.body)) return null;
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
    const out: IexVolumeBar[] = [];
    for (const row of outcome.body as { date?: string; high?: number; low?: number; close?: number; volume?: number }[]) {
        const t = Date.parse(row?.date ?? '');
        if (!Number.isFinite(t) || nowInNewYork(new Date(t)).date !== day) continue;
        if (ok(row.high) && ok(row.low) && ok(row.close) && ok(row.volume)) out.push({ high: row.high, low: row.low, close: row.close, volume: row.volume });
    }
    return out;
}

// Tests only
export async function resetTiingoState() {
    cache.clear();
    inFlight.clear();
    spent = [];
    restored = null;
}
