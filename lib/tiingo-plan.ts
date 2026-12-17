// Tiingo plans and the limits this app keeps under each. Pure: imported by the Profile card as well as the server.
//
// Tiingo's published limits (tiingo.com/about/pricing, checked 2026-12-09):
//   Starter (free): 50 requests an hour, 1,000 a day, 500 unique symbols a month, 1 GB a month.
//   Power:          10,000 requests an hour, 100,000 a day, all symbols, 40 GB a month.
// The app caps itself below them so a bug or a restart loop can't spend the plan: Starter keeps the original
// 40 an hour and 200 a day (acceptance A4); Power keeps 80% of each.
//
// R30: the plan also sets how often the watch chart's one-day view asks IEX for five-minute bars
// (/iex/{ticker}/prices, resampleFreq=5min; INTRADAY_TTL_MS in lib/market/tiingo.ts): Power every 60 seconds,
// Starter at most every 15 minutes (the user's rule, 2026-12-09: Starter may use Tiingo or Finnhub data too). The
// live price in between comes from the IEX WebSocket (lib/market/tiingo-stream.ts) either way.
//
// There is no documented Tiingo endpoint that says which plan a key is on, so the plan is chosen by hand: in Profile →
// API keys for a saved key, or with TIINGO_PLAN=power in .env for the server's TIINGO_API_KEY. Default: Starter.

export const TIINGO_PLANS = ['starter', 'power'] as const;
export type TiingoPlan = (typeof TIINGO_PLANS)[number];
export const DEFAULT_TIINGO_PLAN: TiingoPlan = 'starter';

/** R30: how long the one-day view's five-minute bars are kept (server) and how often an open one-day view asks again
 *  (browser). Here rather than in lib/market/tiingo.ts so the client can read it. */
export const INTRADAY_TTL_MS: Record<TiingoPlan, number> = { power: 60_000, starter: 15 * 60_000 };

export const isTiingoPlan = (value: unknown): value is TiingoPlan =>
    typeof value === 'string' && (TIINGO_PLANS as readonly string[]).includes(value);

/** Anything that isn't a known plan name (missing, misspelt) reads as Starter: the safe side. */
export const parseTiingoPlan = (value: unknown): TiingoPlan => {
    const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return isTiingoPlan(v) ? v : DEFAULT_TIINGO_PLAN;
};

export type TiingoLimits = {
    /** The app's own request caps, shared by every Tiingo REST call (bars, lookups, the Profile check). */
    hourly: number;
    daily: number;
    /** R54: symbols whose daily bars are stored and kept up to date. Starter: held and basket always, then watchlist
     *  symbols first come first served, 30 in all. Power: every symbol looked at, a safety cap of 6,000 by default
     *  (R72; TIINGO_MAX_STORED in .env, 30 to 20,000). */
    maxStored: number;
    /** Requests one background fill (POST /api/market/sync-bars) may make. */
    syncMaxRequests: number;
    /** ETF checks per user per ten minutes when changing the policy basket. */
    etfChecks: number;
};

/** R54 caps on stored symbols. docs/USER_GUIDE.md (#data-storage) quotes both numbers; a test keeps them equal. */
export const STARTER_MAX_STORED = 30;
/** R72: Power's default cap: room for the S&P 500, Russell 2000, Nasdaq 100 and the watchlists, with some to spare. */
export const POWER_MAX_STORED = 6_000;
export const POWER_STORED_MIN = 30;
export const POWER_STORED_MAX = 20_000;

/**
 * R72: Power's cap from TIINGO_MAX_STORED (.env, server only; the browser has no such variable and gets the default).
 * Missing or not a number: the default. Outside 30 to 20,000: the nearest bound, with a warning in the log.
 */
export function powerMaxStored(raw: string | undefined = typeof process !== 'undefined' ? process.env?.TIINGO_MAX_STORED : undefined): number {
    const text = (raw ?? '').trim();
    if (!text) return POWER_MAX_STORED;
    const n = Math.floor(Number(text.replace(/[,_]/g, '')));
    if (!Number.isFinite(n)) {
        console.warn(`[tiingo-plan] TIINGO_MAX_STORED=${JSON.stringify(text)} is not a number; using ${POWER_MAX_STORED}`);
        return POWER_MAX_STORED;
    }
    const clamped = Math.min(POWER_STORED_MAX, Math.max(POWER_STORED_MIN, n));
    if (clamped !== n) console.warn(`[tiingo-plan] TIINGO_MAX_STORED=${n} is outside ${POWER_STORED_MIN}-${POWER_STORED_MAX}; using ${clamped}`);
    return clamped;
}

const powerLimits = (maxStored: number): TiingoLimits =>
    // 6,000 symbols x one request a trading day = 6,000 a day, 7.5% of Power's 80,000; one run may update (or, R72,
    // backfill) all of them: the run's own limit is the cap, the hourly 8,000 is the real brake
    ({ hourly: 8_000, daily: 80_000, maxStored, syncMaxRequests: maxStored, etfChecks: 200 });

export const TIINGO_LIMITS: Record<TiingoPlan, TiingoLimits> = {
    starter: { hourly: 40, daily: 200, maxStored: STARTER_MAX_STORED, syncMaxRequests: 20, etfChecks: 20 },
    power: powerLimits(POWER_MAX_STORED),
};

let powerCache: { raw: string | undefined; limits: TiingoLimits } | null = null;

export const tiingoLimits = (plan: TiingoPlan): TiingoLimits => {
    if (plan !== 'power') return TIINGO_LIMITS.starter;
    const raw = typeof process !== 'undefined' ? process.env?.TIINGO_MAX_STORED : undefined;
    if (!powerCache || powerCache.raw !== raw) powerCache = { raw, limits: powerLimits(powerMaxStored(raw)) };
    return powerCache.limits;
};
