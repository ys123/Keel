// Tiingo (api.tiingo.com): end-of-day prices with each day's cash dividend and split factor, and IEX quotes.
// The free plan allows 50 requests an hour and 1,000 a day, for US stocks and ETFs. Tiingo is the one source of
// daily bars and dividends (stored in market_daily_bars), and of IEX quotes where Finnhub has none. Pure functions,
// covered by tests; the network calls live in lib/market/tiingo.ts.
//
// R30: the watch chart's one-day view also uses IEX intraday prices: GET /iex/{ticker}/prices?startDate=<New York
// today>&resampleFreq=5min&columns=open,high,low,close, regular hours only (parsed in lib/chart/intraday.ts, fetched
// by getTiingoIntraday). IEX is one exchange: prices close to the whole market, a small slice of its volume, so the
// app shows no intraday volume (B92). Daily rows carry the whole market's volume, stored since R71. The stock pages draw their charts themselves (lib/chart, components/chart) from
// these bars; no chart is embedded from another site.

import { isTradingDay } from '@/lib/nyse-calendar';
import type { DailyBar } from '@/lib/market/daily-bars';

export const TIINGO_URL = 'https://api.tiingo.com';

// Our US symbols as Tiingo tickers: BRK.B -> BRK-B. null for anything Tiingo's US feed won't have
// (exchange-prefixed symbols, .SR/.WA listings, crypto pairs).
export function tiingoTicker(symbol: string): string | null {
    const upper = (symbol || '').trim().toUpperCase();
    return /^[A-Z][A-Z0-9]{0,9}(\.[A-Z])?$/.test(upper) ? upper.replace('.', '-') : null;
}

// One /tiingo/daily/<ticker>/prices row as the API sends it. divCash is the cash dividend with that day as
// its ex-date (0 on other days); adjClose is split- and dividend-adjusted.
export type TiingoEodRow = {
    date?: string;
    open?: number;
    high?: number;
    low?: number;
    close?: number;
    adjClose?: number;
    divCash?: number;
    splitFactor?: number;
    /** R71: shares traded that day (all US exchanges), and the same restated for later splits. */
    volume?: number;
    adjVolume?: number;
};

export type TiingoPayout = { exDate: string; payDate: null; amount: number };

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
// R71: a volume is a whole number of shares, 0 allowed (a halted day); anything else is "not sent" (null)
const volumeOf = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : null);
// "2026-12-03T00:00:00.000Z" -> "2026-12-03". Tiingo stamps each row with the exchange date at UTC midnight.
const rowDate = (row: TiingoEodRow) => (typeof row?.date === 'string' ? row.date.slice(0, 10) : '');

const rowsOf = (json: unknown): TiingoEodRow[] | null => (Array.isArray(json) ? (json as TiingoEodRow[]) : null);

// Daily bars oldest first, one per date: raw (unadjusted) open, high, low and close, plus Tiingo's split- and
// dividend-adjusted close, the cash dividend whose ex-date is that day, the split factor and (R71) the day's volume,
// raw and split-adjusted (null when the row has none). A row without a high
// or low (rare, early history) takes them from its open and close. null = not a price list.
export function barsFromTiingo(json: unknown, fetchedAt = new Date().toISOString()): DailyBar[] | null {
    const rows = rowsOf(json);
    if (!rows) return null;
    const byDate = new Map<string, DailyBar>();
    for (const row of rows) {
        const date = rowDate(row);
        if (!ISO_DATE.test(date) || !isTradingDay(date) || !positive(row.open) || !positive(row.close)) continue;
        const high = positive(row.high) ? row.high : Math.max(row.open, row.close);
        const low = positive(row.low) ? row.low : Math.min(row.open, row.close);
        byDate.set(date, {
            date,
            open: row.open,
            high,
            low,
            close: row.close,
            adjClose: positive(row.adjClose) ? row.adjClose : row.close,
            divCash: positive(row.divCash) ? row.divCash : 0,
            splitFactor: positive(row.splitFactor) ? row.splitFactor : 1,
            volume: volumeOf(row.volume),
            adjVolume: volumeOf(row.adjVolume),
            source: 'tiingo',
            fetchedAt,
        });
    }
    return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

// Every cash distribution in stored bars, newest first (the same as payoutsFromTiingo on the raw rows).
export function payoutsFromBars(bars: readonly DailyBar[]): TiingoPayout[] {
    return bars
        .filter((b) => positive(b.divCash))
        .map((b) => ({ exDate: b.date, payDate: null, amount: b.divCash }))
        .sort((a, b) => (a.exDate < b.exDate ? 1 : -1));
}

// Every cash distribution in the rows, newest first. Tiingo has no pay dates in the price feed.
export function payoutsFromTiingo(json: unknown): TiingoPayout[] | null {
    const rows = rowsOf(json);
    if (!rows) return null;
    const byDate = new Map<string, TiingoPayout>();
    for (const row of rows) {
        const date = rowDate(row);
        if (ISO_DATE.test(date) && positive(row.divCash)) byDate.set(date, { exDate: date, payDate: null, amount: row.divCash });
    }
    return [...byDate.values()].sort((a, b) => (a.exDate < b.exDate ? 1 : -1));
}

// The Finnhub /quote shape the rest of the app reads (c current, d change, dp change %, h, l, o, pc previous
// close, t unix seconds), from one /iex row. tngoLast is Tiingo's last trade or mid; without an IEX
// registration `last` is null, so it comes first.
export type TiingoIexRow = {
    ticker?: string;
    tngoLast?: number | null;
    last?: number | null;
    prevClose?: number | null;
    open?: number | null;
    high?: number | null;
    low?: number | null;
    timestamp?: string;
};

export type QuoteLike = { c: number; d: number; dp: number; h: number; l: number; o: number; pc: number; t: number };

export function quoteFromTiingoIex(row: TiingoIexRow): QuoteLike | null {
    const c = positive(row?.tngoLast) ? row.tngoLast : positive(row?.last) ? row.last : null;
    if (c === null) return null;
    const pc = positive(row.prevClose) ? row.prevClose : 0;
    const d = pc ? c - pc : 0;
    const t = Date.parse(row.timestamp ?? '');
    return {
        c,
        d,
        dp: pc ? (d / pc) * 100 : 0,
        h: positive(row.high) ? row.high : c,
        l: positive(row.low) ? row.low : c,
        o: positive(row.open) ? row.open : c,
        pc,
        t: Number.isFinite(t) ? Math.floor(t / 1000) : 0,
    };
}

// /iex?tickers=a,b answers a list; keyed by our symbol (the one asked for), not Tiingo's lower-case ticker.
export function quotesFromTiingoIex(json: unknown, symbols: readonly string[]): Record<string, QuoteLike> {
    const out: Record<string, QuoteLike> = {};
    if (!Array.isArray(json)) return out;
    const bySymbol = new Map(symbols.map((s) => [tiingoTicker(s), s] as const));
    for (const row of json as TiingoIexRow[]) {
        const symbol = bySymbol.get(String(row?.ticker ?? '').toUpperCase());
        const quote = symbol ? quoteFromTiingoIex(row) : null;
        if (symbol && quote) out[symbol] = quote;
    }
    return out;
}

export type TiingoError = 'invalid' | 'quota' | 'no-data' | 'other';

// Tiingo answers errors with an HTTP status and {"detail": "..."}: 401/403 for a bad token, 429 or a "limit"
// message when the hourly or daily allowance is spent, 404 for an unknown ticker. null = a usable answer.
export function tiingoError(status: number, body: unknown): TiingoError | null {
    const detail = typeof (body as { detail?: unknown })?.detail === 'string' ? (body as { detail: string }).detail : '';
    if (status === 429 || /limit|exceeded/i.test(detail)) return 'quota';
    if (status === 401 || status === 403 || /token|authoriz/i.test(detail)) return 'invalid';
    if (status === 404 || /not found|no data/i.test(detail)) return 'no-data';
    if (status >= 400) return 'other';
    return null;
}
