// The live price on the order card (T2): a hint only. The limit and the quantity still come from the previous
// close and the rules (lib/order-calc.ts); a live price never changes them.
//
// Source: Tiingo's IEX stream first. When it has been silent for more than two minutes during regular hours, the
// card asks Finnhub's /quote for its one symbol every 60 seconds instead, and says so.

import { sessionClose } from '@/lib/chart/intraday';

export const STREAM_SILENCE_MS = 2 * 60_000;
export const FINNHUB_POLL_MS = 60_000;

export type LiveSource = 'tiingo' | 'finnhub';
export type LiveCompare =
    | { kind: 'fills'; priceCents: number; limitCents: number }               // at or under the limit
    | { kind: 'above'; priceCents: number; limitCents: number; pct: number }; // pct over the limit, e.g. 0.0042

/** Live price against the (highest) limit, both in cents. */
export function compareLive(priceCents: number, limitCents: number): LiveCompare | null {
    if (!(priceCents > 0) || !(limitCents > 0)) return null;
    if (priceCents <= limitCents) return { kind: 'fills', priceCents, limitCents };
    return { kind: 'above', priceCents, limitCents, pct: priceCents / limitCents - 1 };
}

/** Whether the card should fall back to Finnhub: in regular hours and no streamed price for two minutes. */
export function shouldPollFinnhub(opts: { now: number; mountedAt: number; lastStreamAt: number | null; marketOpen: boolean }): boolean {
    if (!opts.marketOpen) return false;
    const since = opts.lastStreamAt ?? opts.mountedAt;
    return opts.now - since > STREAM_SILENCE_MS;
}

/** Use the chart's session boundary, including shortened trading days. */
export const isRegularHours = (minutes: number, tradingDay: boolean, day?: string) =>
    tradingDay && minutes >= 9 * 60 + 30 && minutes < (day ? sessionClose(day) : 16 * 60);
