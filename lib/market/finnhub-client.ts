import 'server-only';
// Finnhub transport (moved out of lib/actions/finnhub.actions.ts in R61, so server code can use it without making it a
// browser-callable server action): the key pool, the request queue, one request per URL at a time, and the
// stale-while-revalidate response cache with its failure cool-down.

import { QUOTE_TTL_SECONDS } from '@/lib/market-data';
import { markFailure, markSuccess } from '@/lib/market/provider-health';
import { getFinnhubKeys } from '@/lib/secrets/finnhub-keys';

export const FINNHUB_BASE_URL = 'https://finnhub.io/api/v1';
// Key pool: each free key has its own 60 req/min, so N keys = N x the quota. Rotated per request. R61: the pool is read
// per request (lib/secrets/finnhub-keys.ts): a key saved in Profile, else the .env pool.
let nextKeyIndex = 0;
const FETCH_TIMEOUT_MS = 5000;
// Finnhub stalls bursts of parallel requests from one key (measured: 4 at once -> most hang),
// so calls are queued. ponytail: per-instance limiter; a shared queue (Redis) if instances multiply.
const MAX_IN_FLIGHT_PER_KEY = 2;
const MAX_CACHE_ENTRIES = 1000;
export const FAILURE_TTL_MS = 60_000;
// Quotes are shared across everyone looking at a symbol: Finnhub cost scales with symbols, not users
export const LIVE_QUOTE_TTL = QUOTE_TTL_SECONDS;
// Long-lived responses also go to the Next data cache, which Vercel shares across all instances
const SHARED_CACHE_MIN_TTL = 60;

// Thrown instead of calling Finnhub while an endpoint is in its failure cool-down; not worth logging again.
export class RecentFailure extends Error {}
export const logFailure = (what: string, symbol: string, e: unknown) => {
    if (!(e instanceof RecentFailure)) console.error(`Error fetching ${what} for`, symbol, e);
};

let activeRequests = 0;
const waitingForSlot: (() => void)[] = [];
const inFlight = new Map<string, Promise<unknown>>();
const responseCache = new Map<string, { value: unknown; freshUntil: number; failed?: boolean }>();

async function withSlot<T>(keyCount: number, run: () => Promise<T>): Promise<T> {
    if (activeRequests >= MAX_IN_FLIGHT_PER_KEY * Math.max(1, keyCount)) await new Promise<void>((resolve) => waitingForSlot.push(resolve));
    activeRequests++;
    try {
        return await run();
    } finally {
        activeRequests--;
        waitingForSlot.shift()?.();
    }
}

// The token travels in a header, so cache keys are the same whichever key served them.
// On 429 the next key in the pool gets a turn.
async function fetchWithKeyPool(url: string, ttl: number, keys: string[]) {
    if (keys.length === 0) throw new Error('No Finnhub API key configured (Profile → API keys, or FINNHUB_API_KEYS)');
    let res: Response | null = null;
    for (let attempt = 0; attempt < keys.length; attempt++) {
        const key = keys[nextKeyIndex++ % keys.length];
        res = await fetch(url, {
            headers: { 'X-Finnhub-Token': key },
            // Without a timeout a stalled Finnhub socket holds the page for Node's 300s default
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            ...(ttl >= SHARED_CACHE_MIN_TTL ? { next: { revalidate: ttl } } : { cache: 'no-store' as const }),
        });
        if (res.status !== 429) break;
    }
    return res!;
}

// One network call per URL at a time, however many pages ask for it
export function request<T>(url: string, ttl = 0): Promise<T> {
    let pending = inFlight.get(url) as Promise<T> | undefined;
    if (!pending) {
        pending = getFinnhubKeys().then((keys) => withSlot(keys.length, async () => {
            const res = await fetchWithKeyPool(url, ttl, keys).catch((e) => {
                markFailure('finnhub', 'unreachable');
                throw e;
            });
            if (!res.ok) {
                markFailure('finnhub', `HTTP ${res.status}`);
                const text = await res.text().catch(() => '');
                throw new Error(`Fetch failed ${res.status}: ${text}`);
            }
            markSuccess('finnhub');
            return (await res.json()) as T;
        })).finally(() => inFlight.delete(url));
        inFlight.set(url, pending);
    }
    return pending;
}

// Stale-while-revalidate: after the first fetch nobody waits on Finnhub; expired entries
// are served instantly and refreshed in the background.
export async function fetchJSON<T>(url: string, revalidateSeconds = 0): Promise<T> {
    if (!revalidateSeconds) return request<T>(url);

    const store = (entry: { value: unknown; freshUntil: number; failed?: boolean }) => {
        if (responseCache.size >= MAX_CACHE_ENTRIES) responseCache.delete(responseCache.keys().next().value!);
        responseCache.set(url, entry);
    };
    const refresh = () => request<T>(url, revalidateSeconds).then(
        (value) => {
            store({ value, freshUntil: Date.now() + revalidateSeconds * 1000 });
            return value;
        },
        (error) => {
            // A stalling endpoint fails fast for a minute instead of costing every visitor the full timeout.
            // A stale value keeps being served, but its next refresh also waits out the cool-down.
            const existing = responseCache.get(url);
            store(existing && !existing.failed
                ? { value: existing.value, freshUntil: Date.now() + FAILURE_TTL_MS }
                : { value: null, freshUntil: Date.now() + FAILURE_TTL_MS, failed: true });
            throw error;
        },
    );

    const hit = responseCache.get(url);
    if (!hit || (hit.failed && hit.freshUntil < Date.now())) return refresh();
    if (hit.failed) throw new RecentFailure(`Finnhub request failed recently: ${url.split('?')[0]}`);
    if (hit.freshUntil < Date.now()) refresh().catch(() => { /* keep serving the stale value */ });
    return hit.value as T;
}


/** R61: after a Finnhub key is saved or removed, endpoints in their failure cool-down are tried again at once. */
export function clearFinnhubFailures(): number {
    let n = 0;
    for (const [url, entry] of responseCache) if (entry.failed) { responseCache.delete(url); n++; }
    return n;
}

/** Whether any Finnhub key is available for this request (a saved key or the .env pool). */
export async function hasFinnhubKey(): Promise<boolean> {
    return (await getFinnhubKeys()).length > 0;
}

/**
 * R61 "Pull now": fetch these quotes again, past both caches (this map and the Next data cache), through the usual
 * queue, and keep the answers as fresh. Returns how many came back with a price.
 */
export async function refetchQuotes(symbols: string[]): Promise<number> {
    const results = await Promise.all(symbols.map(async (symbol) => {
        const url = `${FINNHUB_BASE_URL}/quote?symbol=${encodeURIComponent(symbol)}`;
        try {
            const value = await request<{ c?: number }>(url, 0);
            if (responseCache.size >= MAX_CACHE_ENTRIES) responseCache.delete(responseCache.keys().next().value!);
            responseCache.set(`${url}`, { value, freshUntil: Date.now() + LIVE_QUOTE_TTL * 1000 });
            return value?.c ? 1 : 0;
        } catch (e) {
            logFailure('quote', symbol, e);
            return 0;
        }
    }));
    return results.reduce<number>((a, b) => a + b, 0);
}
