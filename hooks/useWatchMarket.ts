'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { getIntraday, getWatchData } from '@/lib/background/client';
import type { IntradayData } from '@/lib/actions/chart.actions';
import { INTRADAY_TTL_MS } from '@/lib/tiingo-plan';
import { lastCompleteSession } from '@/lib/market/freshness';
import { barsSnapshot, combine, marketClock, projectWatch, tickOf, type Clock, type Snapshot } from '@/lib/chart/live';
import type { WatchData } from '@/lib/chart/store';
import { useLiveQuoteFeed } from '@/hooks/useLiveQuotes';

type Book = Record<string, Snapshot | undefined>;
type Sessions = Record<string, IntradayData | null | undefined>;
const NO_QUOTES: Book = {};

// Re-evaluate the NY session even on a silent connection and after a suspended tab wakes up.
function useClock(enabled: boolean) {
    const [clock, set] = useState<Clock | null>(null);
    useEffect(() => {
        if (!enabled) return;
        const refresh = () => set(document.visibilityState === 'hidden' ? null : marketClock(new Date()));
        refresh();
        const timer = window.setInterval(refresh, 10_000);
        document.addEventListener('visibilitychange', refresh);
        window.addEventListener('online', refresh);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', refresh);
            window.removeEventListener('online', refresh);
        };
    }, [enabled]);
    return enabled ? clock : null;
}

// Each visible chart uses the server's cached 5-minute history. The grid uses just a batch
// quote subscription. Keep refreshing the latest session after a failed initial request.
function useSessions(key: string, day: string, regular: boolean) {
    const [sessions, set] = useState<Sessions>({});
    useEffect(() => {
        if (!key || !day) return;
        let cancelled = false;
        set(prev => Object.fromEntries(key.split(',').map(symbol => [symbol, prev[symbol]?.day === day ? prev[symbol] : undefined])));
        const timers = new Map<string, ReturnType<typeof setTimeout>>();
        const load = async (symbol: string, failures = 0) => {
            const response = await Promise.resolve().then(() => cancelled ? null : getIntraday(symbol)).catch(() => null);
            if (cancelled) return;
            const value = response?.day === day ? response : null;
            set(prev => ({ ...prev, [symbol]: value ?? (prev[symbol]?.day === day ? prev[symbol] : null) }));
            if (regular || !value) {
                const wait = value ? Math.max(INTRADAY_TTL_MS[value.plan], key.includes(',') ? 900_000 : 0)
                    : Math.min(300_000, 30_000 * (2 ** Math.min(4, failures)));
                timers.set(symbol, setTimeout(() => void load(symbol, value ? 0 : failures + 1), wait));
            }
        };
        for (const symbol of key.split(',')) void load(symbol);
        return () => {
            cancelled = true;
            timers.forEach(clearTimeout);
        };
    }, [key, day, regular]);
    return sessions;
}

export type WatchFeed = {
    clock: Clock | null; current: Book; extended: Book; sessions: Sessions;
    online: boolean; failed: boolean; pace: number; setPace: (seconds: number) => void;
};

export function useWatchMarket(symbols: string[], mode: 'history' | 'intraday' | 'grid'): WatchFeed {
    // Sorting the same grid page (including completion of a stats backfill) keeps its subscription.
    const visible = [...new Set(symbols)].sort();
    const key = visible.join(',');
    const clock = useClock(!!key);
    const phase = clock?.phase;
    const active = !!clock && phase !== 'closed';
    const sessionKey = mode === 'intraday' || (mode === 'history' && (phase === 'regular' || phase === 'post')) ? key : '';
    const sessions = useSessions(sessionKey, clock?.day ?? '', phase === 'regular');
    const feed = useLiveQuoteFeed(active ? visible : [], 15_000, true);
    const [pace, setPace] = useState(1);
    const [display, publish] = useState<{ current: Book; extended: Book }>({ current: {}, extended: {} });
    const book = useRef(display);
    const last = useRef(0);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const day = clock?.day;
    useEffect(() => {
        last.current = 0;
        return () => {
            if (timer.current) clearTimeout(timer.current);
            timer.current = null;
        };
    }, [day, key, pace, phase]);
    useEffect(() => {
        if (!key || !clock) return;
        const now = marketClock(new Date());
        const current: Book = {}, extended: Book = {};
        for (const symbol of key.split(',')) {
            const prev = book.current.current[symbol];
            let q = prev?.day === now.day ? prev : undefined;
            const bars = sessions[symbol];
            const seed = bars && barsSnapshot(bars.bars, bars.day, now);
            if (seed) q = combine(q, seed);
            const tick = tickOf(feed.quotes[symbol], now);
            if (tick && tick.value.day === now.day && tick.phase === 'regular') q = combine(q, tick.value);
            if (tick && tick.value.day === now.date && tick.phase === now.phase && tick.phase !== 'regular') extended[symbol] = tick.value;
            current[symbol] = q;
        }
        book.current = { current, extended };
        const flush = () => {
            last.current = Date.now();
            timer.current = null;
            publish(book.current);
        };
        if (!timer.current) {
            const delay = last.current + pace * 1000 - Date.now();
            if (delay <= 0) flush();
            else timer.current = setTimeout(flush, delay);
        }
    }, [feed.quotes, key, sessions, pace, clock]);
    return { clock, current: day ? display.current : NO_QUOTES, extended: display.extended, sessions,
        online: feed.streaming, failed: feed.disconnected, pace, setPace };
}

// A long-lived page crosses the close. Once daily data is eligible, replace the estimate
// with the regular authenticated read. Never turn the browser's last tick into a final close.
export function useWatchSeries(series: WatchData[], feed: WatchFeed) {
    const [confirmed, set] = useState<Record<string, WatchData>>({});
    const { clock, current, sessions } = feed;
    const expected = clock ? lastCompleteSession(new Date(clock.ms)) : '';
    const pending = series.filter(d => d.lastDate < expected && (confirmed[d.symbol]?.lastDate ?? '') < expected)
        .map(d => d.symbol).join(',');
    const lastExpected = useRef('');
    useEffect(() => {
        if (!expected) return;
        const rollover = !!lastExpected.current && lastExpected.current !== expected;
        lastExpected.current = expected;
        if (!pending) return;
        let stopped = false;
        const load = () => {
            for (const symbol of pending.split(',')) {
                void Promise.resolve().then(() => stopped ? null : getWatchData(symbol)).then(d => {
                    if (!stopped && d && d.symbol === symbol && d.lastDate >= expected) set(prev => ({ ...prev, [symbol]: d }));
                }).catch(() => {});
            }
        };
        // The initial render just read the daily series. Do not issue a duplicate on hydration.
        if (rollover) load();
        const id = setInterval(load, 5 * 60_000);
        return () => { stopped = true; clearInterval(id); };
    }, [pending, expected]);
    const base = useMemo(() => series.map(d => confirmed[d.symbol]?.lastDate > d.lastDate ? confirmed[d.symbol] : d), [series, confirmed]);
    const live = useMemo(() => base.map(d => clock
        ? projectWatch(d, current[d.symbol], clock, sessions[d.symbol]?.action) : d), [base, clock, current, sessions]);
    return { base, live };
}
