// Transient watch values only. Never write a quote into a stored daily bar or into a decision input.
import type { LiveQuote } from '@/hooks/useLiveQuotes';
import type { WatchData } from './store';
import type { GridCell } from '@/lib/market/grid';
import { gridInterval, gridWindow, type GridRange } from './grid';
import { addDays, isTradingDay, nowInNewYork } from '@/lib/nyse-calendar';
import { weekKey, type ChartPoint } from './series';
import { OPEN_MINUTES, sessionClose, sessionDay, type IntradayBar } from './intraday';

export type Adjustment = { day: string; dividend: number; split: number };
export type Snapshot = {
    day: string; price: number; at: number; source: 'stream' | 'snapshot' | 'bars';
    ohl?: { open: number; high: number; low: number };
};
export const STALE_MS = 120_000;
// A large discontinuity can mean unreported corporate actions. Keep the standalone quote
// visible, but do not join incompatible price bases until we know the split or the close.
const MAX_UNEXPLAINED_MOVE = 0.35;
export const positive = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0;

export function marketClock(now: Date) {
    const { date, minutes } = nowInNewYork(now);
    const close = sessionClose(date);
    const trading = isTradingDay(date);
    const phase = !trading || minutes < 240 || minutes >= 1200 ? 'closed' :
        minutes < OPEN_MINUTES ? 'pre' : minutes < close ? 'regular' : 'post';
    const day = sessionDay(now);
    let previous = addDays(day, -1);
    while (!isTradingDay(previous)) previous = addDays(previous, -1);
    return { day, date, previous, phase, minutes, close, ms: now.getTime() } as const;
}
export type Clock = ReturnType<typeof marketClock>;

export function tickOf(q: LiveQuote | null | undefined, clock: Clock) {
    if (!q || !positive(q.c) || !positive(q.t) || q.t * 1000 > clock.ms + 5000) return null;
    const at = q.t * 1000;
    const { date, minutes } = nowInNewYork(new Date(at));
    if (!isTradingDay(date) || minutes < 240 || minutes >= 1200) return null;
    const phase = minutes < OPEN_MINUTES ? 'pre' : minutes < sessionClose(date) ? 'regular' : 'post';
    const valid = positive(q.o) && positive(q.h) && positive(q.l) && q.h >= Math.max(q.o, q.c) &&
        q.l <= Math.min(q.o, q.c) && (q.h > q.l || q.c !== q.o);
    const value: Snapshot = { day: date, price: q.c, at, source: q.src === 'tiingo' ? 'stream' : 'snapshot',
        ohl: valid ? { open: q.o!, high: q.h!, low: q.l! } : undefined };
    return { phase, value };
}

/** No back-dating or borrowing a prior session's open. Preserve extrema across sparse ticks. */
export function combine(previous: Snapshot | undefined, next: Snapshot): Snapshot {
    if (!previous || previous.day < next.day) return next;
    if (previous.day > next.day) return previous;
    const newest = previous.at > next.at || (previous.at === next.at && previous.source === 'stream') ? previous : next;
    const base = newest.ohl ?? previous.ohl ?? next.ohl;
    if (!base) return newest;
    return { ...newest, ohl: {
        open: base.open,
        high: Math.max(previous.ohl?.high ?? previous.price, next.ohl?.high ?? next.price),
        low: Math.min(previous.ohl?.low ?? previous.price, next.ohl?.low ?? next.price),
    } };
}

/** Bar timestamps denote interval starts in ET. They are not tick timestamps. */
export function barsSnapshot(bars: readonly IntradayBar[], day: string, clock: Clock): Snapshot | undefined {
    const first = bars[0], last = bars.at(-1);
    if (!last || day !== clock.day || !last.time.startsWith(day + 'T') || !positive(last.close)) return;
    const minutes = Number(last.time.slice(11, 13)) * 60 + Number(last.time.slice(14));
    if (!Number.isFinite(minutes) || minutes < OPEN_MINUTES || minutes >= sessionClose(day) ||
        (day === clock.date && minutes > clock.minutes)) return;
    // Both session and offset refer to the same NY trading day. Resolve DST without assuming the browser's zone.
    const stamp = Date.parse(last.time + ':00Z') + 4 * 3600_000;
    const at = nowInNewYork(new Date(stamp)).minutes === minutes ? stamp : stamp + 3600_000;
    const complete = first.time === day + 'T09:30' && bars.every(b => !b.incomplete && positive(b.open) && positive(b.low) && positive(b.high)
        && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close));
    return { day, at, price: last.close, source: 'bars', ohl: complete ? {
        open: first.open, high: Math.max(...bars.map(b => b.high)), low: Math.min(...bars.map(b => b.low)),
    } : undefined };
}

export type QuoteState = 'live' | 'delayed' | 'stale' | 'offline' | 'waiting' | 'closed' | 'pending' | 'gap';
export function quoteState(clock: Clock, date: string, q: Snapshot | undefined, online: boolean, failed: boolean): QuoteState {
    if (date >= clock.day) return 'closed';
    if (date < clock.previous) return 'gap';
    if (clock.phase !== 'regular') return 'pending';
    if (!q || q.day !== clock.day) return failed ? 'offline' : 'waiting';
    if (failed) return 'offline';
    if (q.source !== 'stream') return clock.ms - q.at > 20 * 60_000 ? 'stale' : 'delayed';
    if (!online) return 'offline';
    return clock.ms - q.at > STALE_MS ? 'stale' : 'live';
}

// Rebuild from the confirmed history on every update, so repeated ticks never compound a distribution or a split.
export function projectWatch(data: WatchData, q: Snapshot | undefined, clock: Clock, action?: Adjustment): WatchData {
    const last = data.points.at(-1);
    if (!q || !last || !positive(q.price) || q.day !== clock.day || last.date !== clock.previous) return data;
    const known = action?.day === q.day ? action : null;
    const div = data.dividends.find(d => d.date === q.day);
    const cash = div?.amount ?? known?.dividend ?? 0;
    const split = data.splits.find(s => s.date === q.day)?.ratio ?? known?.split ?? 1;
    if (!positive(split) || !Number.isFinite(cash) || cash < 0 || !positive(last.price)) return data;
    if (split === 1 && Math.abs(q.price / last.price - 1) > MAX_UNEXPLAINED_MOVE) return data;
    const points = split === 1 ? data.points.slice() : data.points.map(p => ({
        ...p, open: p.open / split, high: p.high / split, low: p.low / split,
        price: p.price / split, trPre: p.trPre / split, trPost: p.trPost / split,
        volume: typeof p.volume === 'number' ? p.volume * split : p.volume,
    }));
    const prev = points.at(-1)!;
    const price = q.price;
    const point: ChartPoint = {
        date: q.day, price, provisional: q.ohl ? 'ohl' : 'price', ...(q.ohl ?? { open: price, high: price, low: price }),
        trPre: prev.trPre * (price + cash) / prev.price,
        trPost: prev.trPost * (price + cash * (div?.keep ?? 1 - data.withholding)) / prev.price,
    };
    points.push(point);
    return { ...data, points,
        dividends: !div && cash > 0 ? [...data.dividends, { date: q.day, amount: cash }] : data.dividends,
        splits: split !== 1 && !data.splits.some(s => s.date === q.day) ? [...data.splits, { date: q.day, ratio: split }] : data.splits,
    };
}

/** Grid order stays tied to confirmed stats. Only update the visible cells, without any per-cell REST requests. */
export function projectCell(c: GridCell, range: GridRange, q: Snapshot | undefined, clock: Clock): GridCell {
    const prev = c.points.at(-1);
    if (!prev || !q || q.day !== clock.day || prev.t !== clock.previous || !positive(q.price) ||
        !positive(prev.c) || Math.abs(q.price / prev.c - 1) > MAX_UNEXPLAINED_MOVE) return c;
    const price = q.price;
    const factor = price / prev.c;
    const iv = gridInterval(range);
    const same = iv === 'week' ? weekKey(q.day) === weekKey(prev.t) : iv === 'month' && q.day.slice(0, 7) === prev.t.slice(0, 7);
    const { from, toDate } = gridWindow(range, q.day);
    const reset = toDate && prev.t < from;
    const points = reset ? [prev] : c.points.slice(0, same ? -1 : undefined);
    const p = { t: q.day, c: price, v: same ? prev.v : null, pre: prev.pre * factor, post: prev.post * factor,
        o: same ? prev.o : q.ohl?.open ?? price, h: Math.max(same ? prev.h : price, q.ohl?.high ?? price),
        l: Math.min(same ? prev.l : price, q.ohl?.low ?? price) };
    points.push(p);
    // A weekly/monthly chart's first plotted point need not be the window's base close.
    const move = (r: number) => (1 + (reset ? 0 : r)) * factor - 1;
    const hi = (h: number) => Math.min(0, move(h));
    const s = c.stats;
    return { ...c, points, lastClose: price, stats: s ? { ...s, ret: move(s.ret), retPre: move(s.retPre),
        retPrice: move(s.retPrice), hi: hi(s.hi), hiPre: hi(s.hiPre), hiPrice: hi(s.hiPrice) } : null };
}

export function bucketBars(bars: readonly IntradayBar[], minutes: number) {
    if (minutes === 5) return bars;
    const out: IntradayBar[] = [];
    for (const b of bars) {
        const t = Number(b.time.slice(11, 13)) * 60 + Number(b.time.slice(14));
        const start = OPEN_MINUTES + Math.floor((t - OPEN_MINUTES) / minutes) * minutes;
        const time = b.time.slice(0, 11) + String(Math.floor(start / 60)).padStart(2, '0') + ':' + String(start % 60).padStart(2, '0');
        const p = out.at(-1);
        if (!p || p.time !== time) out.push({ ...b, time });
        else {
            p.high = Math.max(p.high, b.high);
            p.low = Math.min(p.low, b.low);
            p.close = b.close;
            if (b.incomplete) p.incomplete = true;
        }
    }
    return out;
}
