// R69: the watch page's indicator layers, as pure functions. Input: the daily ChartPoints of one symbol (R27; volume
// from R71 on) over the whole stored history; output: { time, value } series on the same dates. Everything runs in the
// browser from data the page already has: no Tiingo request, no /api call (B262). Too little history gives an empty
// series, never NaN (B261). Each layer is one tick box, one line or one pane, with its own parameters (B264a).

import type { ChartPoint, DividendMarker, SplitMarker } from '@/lib/chart/series';
import type { Basis } from '@/lib/chart/spec';

export type IndPoint = ChartPoint & { volume?: number | null };
export type Pt = { time: string; value: number };

// ---- building blocks on plain arrays (NaN where there isn't enough data yet) ----

export function smaArr(v: readonly number[], n: number): number[] {
    const out = new Array<number>(v.length).fill(NaN);
    if (n < 1) return out;
    let sum = 0;
    for (let i = 0; i < v.length; i++) {
        sum += v[i];
        if (i >= n) sum -= v[i - n];
        if (i >= n - 1) out[i] = sum / n;
    }
    return out;
}

/** EMA seeded with the SMA of the first n values (the TA-Lib convention). */
export function emaArr(v: readonly number[], n: number, from = 0): number[] {
    const out = new Array<number>(v.length).fill(NaN);
    if (n < 1 || v.length - from < n) return out;
    const k = 2 / (n + 1);
    let e = 0;
    for (let i = from; i < from + n; i++) e += v[i];
    e /= n;
    out[from + n - 1] = e;
    for (let i = from + n; i < v.length; i++) {
        e = v[i] * k + e * (1 - k);
        out[i] = e;
    }
    return out;
}

/** Wilder's smoothing (RSI, ATR): first value the mean of n, then (prev × (n − 1) + x) ÷ n. */
function wilder(v: readonly number[], n: number, from: number): number[] {
    const out = new Array<number>(v.length).fill(NaN);
    if (v.length - from < n) return out;
    let s = 0;
    for (let i = from; i < from + n; i++) s += v[i];
    let w = s / n;
    out[from + n - 1] = w;
    for (let i = from + n; i < v.length; i++) {
        w = (w * (n - 1) + v[i]) / n;
        out[i] = w;
    }
    return out;
}

const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
function sd(xs: readonly number[], sample = true) {
    if (xs.length < 2) return NaN;
    const m = mean(xs);
    return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - (sample ? 1 : 0)));
}

const simpleReturns = (v: readonly number[]) => v.map((x, i) => (i === 0 || !(v[i - 1] > 0) ? NaN : x / v[i - 1] - 1));

/** Each value with its date, NaN and non-finite dropped. */
export function toSeries(dates: readonly string[], v: readonly number[]): Pt[] {
    const out: Pt[] = [];
    for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i])) out.push({ time: dates[i], value: v[i] });
    return out;
}

// ---- the indicators ----

export const valuesOf = (points: readonly IndPoint[], basis: Basis) =>
    points.map((p) => (basis === 'post' ? p.trPost : basis === 'pre' ? p.trPre : p.price));

export function bollingerArr(v: readonly number[], n: number, k: number) {
    const mid = smaArr(v, n);
    const up = new Array<number>(v.length).fill(NaN);
    const lo = new Array<number>(v.length).fill(NaN);
    for (let i = n - 1; i < v.length; i++) {
        const s = sd(v.slice(i - n + 1, i + 1), false); // population σ, as TA-Lib and most charting software
        up[i] = mid[i] + k * s;
        lo[i] = mid[i] - k * s;
    }
    return { mid, up, lo };
}

/** Highest and lowest value of the last n sessions (52-week range: n = 252). */
export function rangeArr(v: readonly number[], n: number) {
    const hi = new Array<number>(v.length).fill(NaN);
    const lo = new Array<number>(v.length).fill(NaN);
    for (let i = n - 1; i < v.length; i++) {
        let a = -Infinity;
        let b = Infinity;
        for (let j = i - n + 1; j <= i; j++) { if (v[j] > a) a = v[j]; if (v[j] < b) b = v[j]; }
        hi[i] = a;
        lo[i] = b;
    }
    return { hi, lo };
}

/** % below the highest value so far (0 at a new high). */
export function drawdownArr(v: readonly number[]): number[] {
    let peak = -Infinity;
    return v.map((x) => { if (x > peak) peak = x; return (x / peak - 1) * 100; });
}

/** Sessions since the last highest value so far. */
export function drawdownDaysArr(v: readonly number[]): number[] {
    let peak = -Infinity;
    let at = 0;
    return v.map((x, i) => { if (x >= peak) { peak = x; at = i; } return i - at; });
}

/** Return over the last n sessions, %. */
export const rollingReturnArr = (v: readonly number[], n: number) => v.map((x, i) => (i < n ? NaN : (x / v[i - n] - 1) * 100));

/** Annualized volatility of the last n daily simple returns: sample σ × √252, %. */
export function rollingVolArr(v: readonly number[], n: number): number[] {
    const r = simpleReturns(v);
    return v.map((_, i) => (i < n ? NaN : sd(r.slice(i - n + 1, i + 1)) * Math.sqrt(252) * 100));
}

/** Sharpe over the last n daily returns, risk-free rate 0: mean ÷ sample σ × √252. */
export function rollingSharpeArr(v: readonly number[], n: number): number[] {
    const r = simpleReturns(v);
    return v.map((_, i) => {
        if (i < n) return NaN;
        const w = r.slice(i - n + 1, i + 1);
        const s = sd(w);
        return s > 0 ? (mean(w) / s) * Math.sqrt(252) : NaN;
    });
}

/** Wilder RSI. */
export function rsiArr(close: readonly number[], n: number): number[] {
    const up = close.map((x, i) => (i === 0 ? 0 : Math.max(0, x - close[i - 1])));
    const dn = close.map((x, i) => (i === 0 ? 0 : Math.max(0, close[i - 1] - x)));
    const au = wilder(up, n, 1);
    const ad = wilder(dn, n, 1);
    return close.map((_, i) => (Number.isNaN(au[i]) ? NaN : ad[i] === 0 ? 100 : 100 - 100 / (1 + au[i] / ad[i])));
}

export function macdArr(close: readonly number[], fast: number, slow: number, signal: number) {
    const f = emaArr(close, fast);
    const s = emaArr(close, slow);
    const dif = close.map((_, i) => f[i] - s[i]);
    const first = dif.findIndex((x) => Number.isFinite(x));
    const dea = first < 0 ? dif.map(() => NaN) : emaArr(dif.map((x) => (Number.isFinite(x) ? x : 0)), signal, first);
    const hist = dif.map((x, i) => x - dea[i]);
    return { dif, dea, hist };
}

/** Wilder ATR on the split-adjusted price bars. */
export function atrArr(points: readonly IndPoint[], n: number): number[] {
    const tr = points.map((p, i) => (i === 0 ? p.high - p.low : Math.max(p.high - p.low, Math.abs(p.high - points[i - 1].price), Math.abs(p.low - points[i - 1].price))));
    return wilder(tr, n, 1);
}

/** % above (+) or below (−) the n-session SMA. */
export function deviationArr(v: readonly number[], n: number): number[] {
    const m = smaArr(v, n);
    return v.map((x, i) => (x / m[i] - 1) * 100);
}

/** Where today's value sits among the last n sessions: % of them at or below it (0–100). */
export function percentileArr(v: readonly number[], n: number): number[] {
    return v.map((x, i) => {
        if (i < n - 1) return NaN;
        let le = 0;
        for (let j = i - n + 1; j <= i; j++) if (v[j] <= x) le++;
        return (le / n) * 100;
    });
}

/** Least-squares line through ln(value) against the session number over the whole history, ±1σ and ±2σ of the
 *  residuals: five lines, in price units. */
export function logChannelArr(v: readonly number[]) {
    const idx: number[] = [];
    const ys: number[] = [];
    v.forEach((x, i) => { if (x > 0) { idx.push(i); ys.push(Math.log(x)); } });
    const empty = { mid: v.map(() => NaN), up1: v.map(() => NaN), lo1: v.map(() => NaN), up2: v.map(() => NaN), lo2: v.map(() => NaN), slope: NaN, sigma: NaN };
    if (idx.length < 20) return empty;
    const mx = mean(idx);
    const my = mean(ys);
    let sxy = 0;
    let sxx = 0;
    for (let k = 0; k < idx.length; k++) { sxy += (idx[k] - mx) * (ys[k] - my); sxx += (idx[k] - mx) ** 2; }
    const b = sxy / sxx;
    const a = my - b * mx;
    const res = idx.map((x, k) => ys[k] - (a + b * x));
    const s = Math.sqrt(res.reduce((t, r) => t + r * r, 0) / (res.length - 2));
    const at = (i: number, z: number) => Math.exp(a + b * i + z * s);
    return { mid: v.map((_, i) => at(i, 0)), up1: v.map((_, i) => at(i, 1)), lo1: v.map((_, i) => at(i, -1)), up2: v.map((_, i) => at(i, 2)), lo2: v.map((_, i) => at(i, -2)), slope: b, sigma: s };
}

/** Values of `ref` on `dates` (null where ref has no session that day). */
export function alignTo(dates: readonly string[], ref: readonly { date: string; value: number }[]): (number | null)[] {
    const m = new Map(ref.map((r) => [r.date, r.value]));
    return dates.map((d) => m.get(d) ?? null);
}

/** Beta over the last n sessions both traded: cov(r, r_ref) ÷ var(r_ref), daily simple returns. */
export function rollingBetaArr(v: readonly number[], ref: readonly (number | null)[], n: number): number[] {
    const r: number[] = [];
    const q: number[] = [];
    const at: number[] = [];
    for (let i = 1; i < v.length; i++) {
        const a = ref[i];
        const b = ref[i - 1];
        if (a == null || b == null || !(b > 0) || !(v[i - 1] > 0)) continue;
        r.push(v[i] / v[i - 1] - 1);
        q.push(a / b - 1);
        at.push(i);
    }
    const out = new Array<number>(v.length).fill(NaN);
    for (let k = n - 1; k < r.length; k++) {
        const rr = r.slice(k - n + 1, k + 1);
        const qq = q.slice(k - n + 1, k + 1);
        const mr = mean(rr);
        const mq = mean(qq);
        let c = 0;
        let vq = 0;
        for (let j = 0; j < n; j++) { c += (rr[j] - mr) * (qq[j] - mq); vq += (qq[j] - mq) ** 2; }
        if (vq > 0) out[at[k]] = c / vq;
    }
    return out;
}

/** value ÷ ref (where both exist); the caller restarts it at 1 on the first visible day. */
export const ratioArr = (v: readonly number[], ref: readonly (number | null)[]) => v.map((x, i) => (ref[i] && ref[i]! > 0 ? x / ref[i]! : NaN));

/** Restart a series at 1 (or 0%) on its first point. */
export function rebaseTo(points: readonly Pt[], base: 1 | 0): Pt[] {
    const first = points[0]?.value;
    if (!first) return [];
    return points.map((p) => ({ time: p.time, value: base === 1 ? p.value / first : (p.value / first - 1) * 100 }));
}

/** Split factor applied to amounts paid on `date`: the product of the splits after it (today's shares). */
export function splitFactorAfter(splits: readonly SplitMarker[], date: string) {
    return splits.reduce((f, s) => (s.date > date && s.ratio > 0 ? f * s.ratio : f), 1);
}

/** Each distribution in today's shares, on its ex-date. */
export function distributionAmounts(dividends: readonly DividendMarker[], splits: readonly SplitMarker[]): Pt[] {
    return dividends.filter((d) => d.amount > 0).map((d) => ({ time: d.date, value: d.amount / splitFactorAfter(splits, d.date) }));
}

/** Trailing-12-month distribution rate after withholding: what was paid (ex-dates in the last 365 days), each kept at
 *  its ledger share (R47) or 1 − w, over that day's price. %. */
export function ttmYieldArr(points: readonly IndPoint[], dividends: readonly DividendMarker[], splits: readonly SplitMarker[], withholding: number): number[] {
    const divs = dividends.filter((d) => d.amount > 0).map((d) => ({ date: d.date, cash: (d.amount / splitFactorAfter(splits, d.date)) * (d.keep ?? 1 - withholding) })).sort((a, b) => (a.date < b.date ? -1 : 1));
    if (!divs.length || !points.length) return points.map(() => NaN);
    const first = points[0].date;
    let lo = 0;
    let hi = 0;
    let sum = 0;
    return points.map((p) => {
        const from = shiftDays(p.date, -365);
        while (hi < divs.length && divs[hi].date <= p.date) sum += divs[hi++].cash;
        while (lo < hi && divs[lo].date <= from) sum -= divs[lo++].cash;
        // a full year of history behind the day, or the yield would read low
        if (from < first) return NaN;
        return (sum / p.price) * 100;
    });
}

function shiftDays(date: string, days: number) {
    const t = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
    return new Date(t).toISOString().slice(0, 10);
}

// ---- volume (R71) ----

export const hasVolume = (points: readonly IndPoint[]) => points.some((p) => typeof p.volume === 'number' && p.volume > 0);

/** On-balance volume on the split-adjusted close. */
export function obvArr(points: readonly IndPoint[]): number[] {
    let o = 0;
    return points.map((p, i) => {
        const vol = p.volume ?? 0;
        if (i > 0) o += p.price > points[i - 1].price ? vol : p.price < points[i - 1].price ? -vol : 0;
        return o;
    });
}

/** VWAP from `anchor` (a date) on: Σ typical price × volume ÷ Σ volume, typical = (high + low + close) ÷ 3. */
export function anchoredVwapArr(points: readonly IndPoint[], anchor: string): number[] {
    let pv = 0;
    let vv = 0;
    return points.map((p) => {
        if (p.date < anchor) return NaN;
        const vol = p.volume ?? 0;
        pv += ((p.high + p.low + p.price) / 3) * vol;
        vv += vol;
        return vv > 0 ? pv / vv : NaN;
    });
}

export type ProfileBin = { low: number; high: number; volume: number };

/** Volume by price over the visible window: `bins` equal price bands from the lowest low to the highest high; each
 *  session's volume goes to the band of its close. */
export function volumeProfile(points: readonly IndPoint[], bins: number): ProfileBin[] {
    const usable = points.filter((p) => (p.volume ?? 0) > 0);
    if (!usable.length || bins < 1) return [];
    const lo = Math.min(...usable.map((p) => p.low));
    const hi = Math.max(...usable.map((p) => p.high));
    if (!(hi > lo)) return [];
    const step = (hi - lo) / bins;
    const out: ProfileBin[] = Array.from({ length: bins }, (_, i) => ({ low: lo + i * step, high: lo + (i + 1) * step, volume: 0 }));
    for (const p of usable) out[Math.min(bins - 1, Math.floor((p.price - lo) / step))].volume += p.volume!;
    return out;
}

// ---- weekly / monthly ----

/** Volume of each week or month: the sum of its sessions', on the period's last session (R71, B275). */
export function periodVolumes(points: readonly IndPoint[], key: (date: string) => string): Pt[] {
    const out: Pt[] = [];
    let cur = '';
    for (const p of points) {
        const k = key(p.date);
        const v = p.volume ?? 0;
        if (out.length && k === cur) out[out.length - 1] = { time: p.date, value: out[out.length - 1].value + v };
        else { out.push({ time: p.date, value: v }); cur = k; }
    }
    return out;
}
