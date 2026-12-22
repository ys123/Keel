'use client';

import { useEffect, useState } from "react";
import { isRealtime } from "@/lib/market-data";

// src: 'tiingo' on prices that came over the Tiingo stream (the order card says where its live price is from)
export type LiveQuote = { c?: number; d?: number; dp?: number; h?: number; l?: number; o?: number; pc?: number; t?: number; src?: 'tiingo' };
type Quotes = Record<string, LiveQuote | null>;

// After the server closes or refuses a stream (204 when no Tiingo key is set), try again this long later, and give
// up for this page view after a few tries that never got a message
const STREAM_RETRY_MS = 60_000;
const STREAM_MAX_FAILURES = 3;

// Keep whichever quote is newer: a streamed price must not be replaced by an older polled one
export function mergeQuotes(previous: Quotes, next: Quotes): Quotes {
    const out: Quotes = { ...previous };
    for (const [symbol, quote] of Object.entries(next)) {
        const prev = previous[symbol];
        if (prev?.c && quote?.c && (prev.t ?? 0) > (quote.t ?? 0)) {
            out[symbol] = { ...quote, ...prev };
        } else if (quote || !prev) {
            // The newer quote's source wins: a polled price laid over a streamed one is no longer "from the stream"
            const merged = quote ? { ...(prev ?? {}), ...quote, src: quote.src } : quote;
            // A streamed price without the day's change: work it out from the previous close we already have
            if (merged?.c && quote?.d === undefined && merged.pc) {
                merged.d = merged.c - merged.pc;
                merged.dp = (merged.d / merged.pc) * 100;
            }
            out[symbol] = merged;
        }
    }
    return out;
}

// Live prices for the symbols on screen, from two sources laid over the server-rendered quote:
// - Tiingo's IEX WebSocket through /api/quotes/stream (Server-Sent Events), when a Tiingo key is set, in any mode;
// - realtime mode only: polling the shared /api/quotes cache every 15 seconds while the tab is visible.
// In cached mode without a Tiingo key prices come from the server render (Finnhub, cached up to an hour, stale-while-revalidate).
export function useLiveQuotes(symbols: string[], intervalMs = 15_000) {
    return useLiveQuoteFeed(symbols, intervalMs).quotes;
}

// The same, plus whether the Tiingo stream is up right now (R64: the freshness label says "live" only then)
export function useLiveQuoteFeed(symbols: string[], intervalMs = 15_000, watch = false): { quotes: Quotes; streaming: boolean; disconnected: boolean } {
    const [quotes, setQuotes] = useState<Quotes>({});
    // The symbol set whose stream is up now: a new set starts as not streaming until its own stream says so
    const [streamingKey, setStreamingKey] = useState<string | null>(null);
    const [downKey, setDownKey] = useState<string | null>(null);
    const key = symbols.join(",");

    useEffect(() => {
        if (watch) {
            setQuotes({});
            setStreamingKey(null);
            setDownKey(null);
        }
        if (!key) return;
        let cancelled = false;
        const cleanups: (() => void)[] = [];

        const receive = (next: Quotes) => {
            if (cancelled) return;
            if (!watch) { setQuotes(previous => mergeQuotes(previous, next)); return; }
            // Never inherit yesterday's OHLC fields or an untrusted timestamp on a watch chart.
            const list = key.split(',');
            setQuotes(previous => {
                const out = { ...previous };
                for (const symbol of list) {
                    const q = next[symbol];
                    if (!q?.c || !q.t || q.c <= 0 || !Number.isFinite(q.c) || !Number.isFinite(q.t) || q.t * 1000 > Date.now() + 5000) continue;
                    const old = previous[symbol];
                    if (!old?.t || q.t > old.t || (q.t === old.t && old.src !== 'tiingo')) out[symbol] = q;
                }
                return out;
            });
        };

        if (typeof EventSource !== "undefined") {
            let source: EventSource | null = null;
            let retry: ReturnType<typeof setTimeout> | null = null;
            let failures = 0;
            const open = () => {
                retry = null;
                if (cancelled) return;
                source = new EventSource(`/api/quotes/stream?symbols=${encodeURIComponent(key)}`);
                source.addEventListener("status", (ev) => {
                    failures = 0;
                    let up = true;
                    try { up = JSON.parse((ev as MessageEvent<string>).data) !== "down"; } catch { /* a bare status counts as up */ }
                    if (!cancelled) { setStreamingKey(up ? key : null); setDownKey(up ? null : key); }
                });
                source.addEventListener("quotes", (ev) => {
                    try {
                        const next = JSON.parse((ev as MessageEvent<string>).data) as Quotes;
                        for (const q of Object.values(next)) if (q) q.src = 'tiingo';
                        if (!cancelled) {
                            receive(next);
                            setStreamingKey(key);
                            setDownKey(null);
                        }
                    } catch { /* ignore a malformed event */ }
                });
                source.onerror = () => {
                    if (!cancelled) { setStreamingKey(null); setDownKey(key); }
                    // CLOSED: the server said no (204, 401, 429); CONNECTING: the browser is already retrying
                    if (source?.readyState !== EventSource.CLOSED || cancelled || retry) return;
                    failures++;
                    if (failures < STREAM_MAX_FAILURES || watch) retry = setTimeout(open,
                        STREAM_RETRY_MS * (watch ? Math.min(failures, 5) : 1));
                };
            };
            open();
            cleanups.push(() => {
                source?.close();
                if (retry) clearTimeout(retry);
            });
        }

        if (isRealtime || watch) {
            const load = async () => {
                if (document.visibilityState !== "visible") return;
                try {
                    const res = await fetch(`/api/quotes?symbols=${encodeURIComponent(key)}`);
                    if (res.ok && !cancelled) {
                        const next = (await res.json()) as Quotes;
                        if (!cancelled) receive(next);
                    }
                } catch { /* keep the last good prices */ }
            };
            const onVisibility = () => { if (document.visibilityState === "visible") load(); };
            if (watch) void load();
            const interval = setInterval(load, isRealtime ? intervalMs : 5 * 60_000);
            document.addEventListener("visibilitychange", onVisibility);
            cleanups.push(() => {
                clearInterval(interval);
                document.removeEventListener("visibilitychange", onVisibility);
            });
        }

        return () => {
            cancelled = true;
            cleanups.forEach((fn) => fn());
        };
    }, [key, intervalMs, watch]);

    return { quotes, streaming: !!key && streamingKey === key, disconnected: !!key && downKey === key };
}
