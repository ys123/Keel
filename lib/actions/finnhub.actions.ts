// Provider helpers must never become browser-callable Server Actions.
import 'server-only';

import { POPULAR_STOCKS } from '@/lib/constants';
import { cache } from 'react';
import { hasFinnhubCompanyData, hasFinnhubQuotes } from '@/lib/markets';
import { isRateLimited } from '@/lib/rate-limit';
import { getAuthoritativeSession } from '@/lib/better-auth/auth';
import { getTiingoQuotes } from '@/lib/market/tiingo';
import { FAILURE_TTL_MS, FINNHUB_BASE_URL, LIVE_QUOTE_TTL, fetchJSON, hasFinnhubKey, logFailure, request } from '@/lib/market/finnhub-client';

type FinnhubQuote = {
    c?: number;  // current
    d?: number;  // change
    dp?: number; // change %
    h?: number;  // day high
    l?: number;  // day low
    o?: number;  // open
    pc?: number; // previous close
    t?: number;  // unix time of the last trade
};

type FinnhubStockMetrics = {
    metric?: {
        dividendYieldIndicatedAnnual?: number | null;
    };
};

type FinnhubCompanyProfile = {
    currency?: string;
    exchange?: string;
    logo?: string;
    marketCapitalization?: number;
    name?: string;
    ticker?: string;
    finnhubIndustry?: string;
    weburl?: string;
};

type FinnhubSymbol = {
    symbol?: string;
    type?: string; // "Common Stock", "ETP", "ADR", ...
};

type SearchStockCandidate = FinnhubSearchResult & {
    __exchange?: string;
};

const FINNHUB_EXCHANGE_SUFFIXES = new Set([
    'AS', 'AT', 'AX', 'BA', 'BK', 'BO', 'BR', 'CO', 'DE', 'F', 'HE', 'HK',
    'IL', 'IS', 'JK', 'JO', 'KL', 'KQ', 'KS', 'L', 'LS', 'MC', 'MI', 'MX',
    'NS', 'NZ', 'OL', 'PA', 'PR', 'SA', 'SI', 'SR', 'SS', 'ST', 'SW', 'SZ', 'T',
    'TA', 'TO', 'TW', 'TWO', 'V', 'VI', 'WA',
]);

function getExchangeLabel(symbol: string, exchange?: string) {
    if (exchange?.trim()) {
        return exchange.trim();
    }

    const parts = symbol.split('.');
    const suffix = parts.length > 1 ? parts[parts.length - 1].toUpperCase() : '';

    if (!suffix) {
        return 'US';
    }

    return FINNHUB_EXCHANGE_SUFFIXES.has(suffix) ? suffix : 'US';
}

export async function getQuote(symbol: string, revalidateSeconds = 0) {
    try {
        const url = `${FINNHUB_BASE_URL}/quote?symbol=${encodeURIComponent(symbol)}`;
        // Real-time by default; shared views pass a short cache to stay inside Finnhub's 60 req/min
        return await fetchJSON<FinnhubQuote>(url, revalidateSeconds);
    } catch (e) {
        logFailure('quote', symbol, e);
        return null;
    }
}

// Shared, short-lived quotes for anything shown live on screen (pages and /api/quotes)
export async function getLiveQuotes(symbols: string[]) {
    // Symbols the free plan can't price are skipped instead of spending a request on a 403
    const quotes = await Promise.all(symbols.map((s) => (hasFinnhubQuotes(s) ? getQuote(s, LIVE_QUOTE_TTL) : null)));
    // US symbols Finnhub couldn't price (an outage, a spent quota) get Tiingo's IEX quote when a key is set:
    // one request for all of them, cached ten minutes
    const missing = symbols.filter((s, i) => !quotes[i]?.c && hasFinnhubCompanyData(s));
    const tiingo: Record<string, FinnhubQuote> = missing.length ? await getTiingoQuotes(missing).catch(() => ({})) : {};
    return Object.fromEntries(symbols.map((s, i) => [s, quotes[i]?.c ? quotes[i] : (tiingo[s] ?? null)]));
}

export async function getCompanyProfile(symbol: string) {
    // Profiles exist for stocks Finnhub free covers; crypto pairs and non-US listings have none
    if (!hasFinnhubCompanyData(symbol)) return null;
    try {
        const url = `${FINNHUB_BASE_URL}/stock/profile2?symbol=${encodeURIComponent(symbol)}`;
        // Cache profile for 24 hours
        return await fetchJSON<FinnhubCompanyProfile>(url, 86400);
    } catch (e) {
        logFailure('profile', symbol, e);
        return null;
    }
}

// Every US exchange-traded product (ETFs and ETNs), from one daily download of Finnhub's US symbol list (~31k
// listings). Finnhub serves it as a static file rebuilt daily with no delta or ETag support: ~1.3 MB compressed,
// 7 MB of JSON. Kept as a set of symbols, not in responseCache.
const US_LISTINGS_TTL_MS = 24 * 60 * 60 * 1000;
let usListings: { etps: Set<string>; all: Set<string>; freshUntil: number } | null = null;
let usListingsLoad: Promise<void> | null = null;

function loadUsListings() {
    usListingsLoad ??= request<FinnhubSymbol[]>(`${FINNHUB_BASE_URL}/stock/symbol?exchange=US`)
        .then((list) => {
            const etps = new Set<string>();
            const all = new Set<string>();
            for (const { symbol, type } of list ?? []) {
                if (!symbol) continue;
                all.add(symbol.toUpperCase());
                if (type === 'ETP') etps.add(symbol.toUpperCase());
            }
            usListings = { etps, all, freshUntil: Date.now() + US_LISTINGS_TTL_MS };
        })
        .catch((e) => {
            // Keep any previous map, and don't download 7 MB again on every page view while Finnhub is failing
            usListings = { etps: usListings?.etps ?? new Set(), all: usListings?.all ?? new Set(), freshUntil: Date.now() + FAILURE_TTL_MS };
            throw e;
        })
        .finally(() => { usListingsLoad = null; });
    return usListingsLoad;
}

async function ensureUsListings(symbol: string) {
    try {
        if (!usListings) await loadUsListings();
        else if (usListings.freshUntil < Date.now()) loadUsListings().catch(() => { /* keep serving the stale map */ });
    } catch (e) {
        logFailure('US symbol list', symbol, e);
    }
}

// Whether Finnhub's US symbol list types this listing as an exchange-traded product (ETFs and ETNs). False when the
// list couldn't be loaded, so nothing spends an ETF-only request on a stock.
export async function isUsEtp(symbol: string): Promise<boolean> {
    if (!hasFinnhubCompanyData(symbol) || !(await hasFinnhubKey())) return false;
    await ensureUsListings(symbol);
    return usListings?.etps.has(symbol.toUpperCase()) ?? false;
}

/** Test report BUG-14: does this US symbol exist? true / false from Finnhub's US symbol list (backed by a quote, so a
 *  listing the daily list missed still opens); null when it can't be told (no key, list not loaded, not a US symbol). */
export async function usSymbolExists(symbol: string): Promise<boolean | null> {
    const s = symbol.toUpperCase();
    if (!hasFinnhubCompanyData(s) || !(await hasFinnhubKey())) return null;
    await ensureUsListings(s);
    if (!usListings?.all.size) return null;
    if (usListings.all.has(s)) return true;
    const q = await getQuote(s, 3600);
    return q ? (q.c ?? 0) > 0 : null;
}

type FinnhubEarnings = { earningsCalendar?: { date?: string; symbol?: string }[] };

// R27: a stock's earnings dates between two days, for the chart's markers. Cached 12 hours; [] when unknown.
export async function getEarningsDates(symbol: string, from: string, to: string): Promise<string[]> {
    if (!hasFinnhubCompanyData(symbol) || !(await hasFinnhubKey())) return [];
    try {
        const url = `${FINNHUB_BASE_URL}/calendar/earnings?from=${from}&to=${to}&symbol=${encodeURIComponent(symbol)}`;
        const data = await fetchJSON<FinnhubEarnings>(url, 12 * 3600);
        const dates = (data?.earningsCalendar ?? [])
            .filter((e) => (e.symbol ?? '').toUpperCase() === symbol.toUpperCase() && /^\d{4}-\d{2}-\d{2}$/.test(e.date ?? ''))
            .map((e) => e.date as string);
        return [...new Set(dates)].sort();
    } catch (e) {
        logFailure('earnings', symbol, e);
        return [];
    }
}

export async function getStockMetrics(symbol: string): Promise<number | null> {
    if (!hasFinnhubCompanyData(symbol)) return null;
    if (!(await hasFinnhubKey())) {
        console.error('FINNHUB API key is not configured');
        return null;
    }

    try {
        const url = `${FINNHUB_BASE_URL}/stock/metric?symbol=${encodeURIComponent(symbol)}&metric=all`;
        const data = await fetchJSON<FinnhubStockMetrics>(url, 3600);
        const dividendYield = data?.metric?.dividendYieldIndicatedAnnual;
        return typeof dividendYield === 'number' && Number.isFinite(dividendYield)
            ? dividendYield
            : null;
    } catch (error) {
        logFailure('stock metrics', symbol, error);
        return null;
    }
}

export async function getWatchlistData(symbols: string[]) {
    if (!symbols || symbols.length === 0) return [];

    // Fetch quotes and profiles in parallel
    const promises = symbols.map(async (sym) => {
        const covered = hasFinnhubQuotes(sym);
        const [quote, profile] = covered
            ? await Promise.all([getQuote(sym, LIVE_QUOTE_TTL), getCompanyProfile(sym)])
            : [null, null];

        return {
            symbol: sym,
            price: quote?.c || 0,
            change: quote?.d || 0,
            changePercent: quote?.dp || 0,
            quoteTime: quote?.t || 0, // R64: the freshness label shows the newest quote time
            currency: profile?.currency || 'USD',
            name: profile?.name || sym,
            logo: profile?.logo,
            marketCap: profile?.marketCapitalization,
            peRatio: 0 // Finnhub 'quote' and 'profile2' don't easily give real-time PE. Might need 'metric' endpoint, but skipping for now to save rate limits.
        };
    });

    return await Promise.all(promises);
}

class SearchUnavailable extends Error {
    constructor(readonly reason: 'no_key' | 'signed_out' | 'failed') { super(reason); }
}

// The search itself; throws when Finnhub can't be asked (no key, signed out, request failed), so the palette can
// tell "search failed" from "nothing matches" (test report BUG-03).
async function findStocks(query?: string): Promise<StockWithWatchlistStatus[]> {
    {
        if (query !== undefined && (typeof query !== 'string' || query.length > 64)) throw new Error('Invalid search');
        const trimmed = query?.trim() ?? '';
        if (trimmed) {
            const userId = (await getAuthoritativeSession())?.user?.id;
            if (!userId) throw new SearchUnavailable('signed_out');
            if (await isRateLimited(`search:user:${userId}`, 60, 60)
                || await isRateLimited('search:instance', 300, 60)) throw new SearchUnavailable('failed');
        }
        if (!(await hasFinnhubKey())) throw new SearchUnavailable('no_key');

        let results: SearchStockCandidate[] = [];

        if (!trimmed) {
            // Shown in the palette on every page, so no API calls: Finnhub's free tier is 60 req/min
            results = POPULAR_STOCKS.map(({ symbol, name, exchange }) => ({
                symbol,
                description: name,
                displaySymbol: symbol,
                type: 'Common Stock',
                __exchange: exchange,
            }));
        } else {
            const url = `${FINNHUB_BASE_URL}/search?q=${encodeURIComponent(trimmed)}`;
            const data = await fetchJSON<FinnhubSearchResponse>(url, 1800);
            results = Array.isArray(data?.result) ? data.result : [];
        }

        const mapped: StockWithWatchlistStatus[] = results
            .map((r) => {
                const upper = (r.symbol || '').toUpperCase();
                const name = r.description || upper;
                const exchangeFromProfile = r.__exchange;
                const exchange = getExchangeLabel(upper, exchangeFromProfile);
                const type = r.type || 'Stock';
                const item: StockWithWatchlistStatus = {
                    symbol: upper,
                    name,
                    exchange,
                    type,
                    isInWatchlist: false,
                };
                return item;
            })
            .slice(0, 15);

        return mapped;
    }
}

export const searchStocks = cache(async (query?: string): Promise<StockWithWatchlistStatus[]> => {
    try {
        return await findStocks(query);
    } catch (err) {
        console.error('Error in stock search:', err);
        return [];
    }
});

export type StockSearchResult = { ok: true; stocks: StockWithWatchlistStatus[] } | { ok: false; reason: 'no_key' | 'signed_out' | 'failed' };

/** The search palette's server action (2026-12-16: the user asked for the palette's original search back, a server
 *  action as upstream had it). Unlike searchStocks it says when the search failed. */
export async function paletteResults(query: string): Promise<StockSearchResult> {
    try {
        if (typeof query !== 'string' || !query.trim() || query.length > 64) return { ok: false, reason: 'failed' };
        return { ok: true, stocks: await findStocks(query) };
    } catch (err) {
        const reason = err instanceof SearchUnavailable ? err.reason : 'failed';
        if (!(err instanceof SearchUnavailable)) console.error('Error in stock search:', err);
        return { ok: false, reason };
    }
}
