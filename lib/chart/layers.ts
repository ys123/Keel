// R69: the watch page's layer catalogue and how a chosen layer becomes lines on the chart. One row of the catalogue is
// one tick box: one line (or a few lines of the same indicator, like Bollinger's three) on the main chart, or one pane
// under it, with its own parameters (B264a). A kind marked `multi` can be added more than once (SMA 50 and SMA 200).
// The same ids are the keys of WatchLayers.<id> in messages (R80: each has an info text) and #layer-<id> in the guide.

import {
    alignTo, anchoredVwapArr, atrArr, bollingerArr, deviationArr, distributionAmounts, drawdownArr, drawdownDaysArr, emaArr, hasVolume,
    logChannelArr, macdArr, obvArr, percentileArr, ratioArr, rangeArr, rebaseTo, rollingBetaArr, rollingReturnArr, rollingSharpeArr, rollingVolArr,
    rsiArr, smaArr, toSeries, ttmYieldArr, valuesOf, volumeProfile, type IndPoint, type ProfileBin, type Pt,
} from '@/lib/chart/indicators';
import { weekKey, type DividendMarker, type Interval, type SplitMarker } from '@/lib/chart/series';
import type { Basis } from '@/lib/chart/spec';
import type { LayerSetting } from '@/lib/chart/watch-layout';
import { dpsTtmArr, peTtmArr, revenueTtmArr, sharesArr, type FundamentalSeries, type FundamentalsResult } from '@/lib/fundamentals/series';

export type LayerGroup = 'overlay' | 'pane' | 'long' | 'fund';
export type ParamSpec = { key: string; min: number; max: number; step?: number; def: number };
export type LayerDef = {
    kind: string;
    group: LayerGroup;
    /** main: drawn over the price; pane: its own pane under the chart (at most four panes). */
    where: 'main' | 'pane';
    params: ParamSpec[];
    multi?: boolean;
    /** Needs daily volume (R71). */
    volume?: boolean;
    /** Only for a fund or a stock that pays distributions. */
    payer?: boolean;
    /** Needs a second symbol's bars (SPY or the user's pick). */
    ref?: boolean;
    /** Stocks only (R76). */
    stock?: boolean;
    /** Needs the stock's quarterly fundamentals from Alpha Vantage (R76; fundamental_series). */
    fundamentals?: boolean;
    /** Allowed in compare mode (one line per symbol). */
    compare?: boolean;
    /** Part of the main chart that works in the one-day view? None do: daily data only. */
};

const P = (key: string, def: number, min: number, max: number, step = 1): ParamSpec => ({ key, def, min, max, step });

export const LAYERS: LayerDef[] = [
    { kind: 'sma', group: 'overlay', where: 'main', params: [P('n', 200, 2, 500)], multi: true },
    { kind: 'ema', group: 'overlay', where: 'main', params: [P('n', 200, 2, 500)], multi: true },
    { kind: 'range52', group: 'overlay', where: 'main', params: [P('n', 252, 20, 1000)] },
    { kind: 'bollinger', group: 'overlay', where: 'main', params: [P('n', 20, 5, 200), P('k', 2, 0.5, 4, 0.5)] },
    { kind: 'vwap', group: 'overlay', where: 'main', params: [], volume: true },
    { kind: 'vprofile', group: 'overlay', where: 'main', params: [P('bins', 24, 6, 60)], volume: true },
    { kind: 'drawdown', group: 'pane', where: 'pane', params: [], compare: true },
    { kind: 'rollret', group: 'pane', where: 'pane', params: [P('n', 252, 20, 1260)], compare: true },
    { kind: 'rollvol', group: 'pane', where: 'pane', params: [P('n', 252, 20, 1260)], compare: true },
    { kind: 'ttmyield', group: 'pane', where: 'pane', params: [], payer: true },
    { kind: 'volume', group: 'pane', where: 'pane', params: [], volume: true },
    { kind: 'obv', group: 'pane', where: 'pane', params: [], volume: true },
    { kind: 'rsi', group: 'pane', where: 'pane', params: [P('n', 14, 2, 100)] },
    { kind: 'macd', group: 'pane', where: 'pane', params: [P('fast', 12, 2, 100), P('slow', 26, 3, 200), P('signal', 9, 2, 100)] },
    { kind: 'atr', group: 'pane', where: 'pane', params: [P('n', 14, 2, 100)] },
    { kind: 'logchannel', group: 'long', where: 'main', params: [] },
    { kind: 'dev200', group: 'long', where: 'pane', params: [P('n', 200, 20, 500)] },
    { kind: 'pctile', group: 'long', where: 'pane', params: [P('years', 5, 1, 10)] },
    { kind: 'ddays', group: 'long', where: 'pane', params: [] },
    { kind: 'sharpe', group: 'long', where: 'pane', params: [P('n', 252, 60, 1260)] },
    { kind: 'beta', group: 'long', where: 'pane', params: [P('n', 252, 60, 1260)], ref: true },
    { kind: 'rs', group: 'long', where: 'pane', params: [], ref: true },
    { kind: 'dist', group: 'long', where: 'pane', params: [], payer: true },
    // R76: a stock's fundamentals, one tick box and one pane each (B264a)
    { kind: 'pe', group: 'fund', where: 'pane', params: [], stock: true, fundamentals: true },
    { kind: 'shares', group: 'fund', where: 'pane', params: [], stock: true, fundamentals: true },
    { kind: 'revenue', group: 'fund', where: 'pane', params: [], stock: true, fundamentals: true },
    { kind: 'dps', group: 'fund', where: 'pane', params: [], stock: true, payer: true },
];

export const LAYER_BY_KIND = new Map(LAYERS.map((d) => [d.kind, d]));
export const MAX_PANES = 4;
/** Each pane's height under the main chart. */
export const PANE_HEIGHT = 120;
export const DEFAULT_REF = 'SPY';
/** Layer colours in turn (the canvas doesn't read CSS variables; PriceChart's dark theme). */
export const LAYER_COLORS = ['#e6b35a', '#b39cf0', '#e88a7a', '#8fb4e8', '#9fd7a8', '#d8a0c8'];
const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;

/** A layer's parameters: the stored ones inside their ranges, the defaults otherwise. `ref` (beta, RS) is a symbol. */
export function paramsOf(setting: Pick<LayerSetting, 'kind' | 'params'>): Record<string, number> & { ref?: string } {
    const def = LAYER_BY_KIND.get(setting.kind);
    const out: Record<string, number> & { ref?: string } = {};
    for (const p of def?.params ?? []) {
        const raw = Number(setting.params?.[p.key]);
        out[p.key] = Number.isFinite(raw) ? Math.min(p.max, Math.max(p.min, p.step && p.step < 1 ? Math.round(raw / p.step) * p.step : Math.round(raw))) : p.def;
    }
    if (def?.ref) {
        const r = typeof setting.params?.ref === 'string' ? setting.params.ref.toUpperCase() : '';
        out.ref = SYMBOL.test(r) ? r : DEFAULT_REF;
    }
    if (setting.kind === 'vwap' && typeof setting.params?.anchor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(setting.params.anchor)) (out as Record<string, unknown>).anchor = setting.params.anchor;
    return out;
}

/** A parameter typed in the gear: a number inside its range, else null (refused). */
export function validParam(kind: string, key: string, raw: string): number | null {
    const p = LAYER_BY_KIND.get(kind)?.params.find((x) => x.key === key);
    const n = Number(raw);
    if (!p || raw.trim() === '' || !Number.isFinite(n) || n < p.min || n > p.max) return null;
    return n;
}

export const paneCount = (layers: readonly LayerSetting[]) => layers.filter((l) => LAYER_BY_KIND.get(l.kind)?.where === 'pane').length;

/** Whether one more layer of `kind` fits: at most four panes (B263). */
export const canAdd = (layers: readonly LayerSetting[], kind: string) => LAYER_BY_KIND.get(kind)?.where !== 'pane' || paneCount(layers) < MAX_PANES;

export function newLayer(layers: readonly LayerSetting[], kind: string, params: Record<string, number | string> = {}): LayerSetting {
    let k = 1;
    while (layers.some((l) => l.uid === `${kind}-${k}`)) k++;
    const def = LAYER_BY_KIND.get(kind);
    const base: Record<string, number | string> = {};
    for (const p of def?.params ?? []) base[p.key] = p.def;
    return { uid: `${kind}-${k}`, kind, params: { ...base, ...params } };
}

// ---- turning a layer into what the chart draws ----

/** `up`: a histogram bar's colour (volume: the close rose or held). */
export type LayerLine = { key: string; data: (Pt & { up?: boolean })[]; style?: 'solid' | 'dashed' | 'dotted'; kind?: 'line' | 'area' | 'histogram'; colorIndex?: number };
export type LayerOut = {
    uid: string;
    kind: string;
    where: 'main' | 'pane';
    lines: LayerLine[];
    /** Dotted levels on a pane (RSI 30 / 70). */
    levels?: number[];
    /** How a pane's numbers read: % or a plain number or shares. */
    format?: 'pct' | 'num' | 'vol' | 'ratio' | 'money';
    profile?: ProfileBin[];
    /** Why it shows nothing (too little history, no volume, not a payer, the reference not loaded yet). */
    empty?: 'short' | 'noVolume' | 'payerOnly' | 'loading' | 'loadFailed' | 'priceOnly' | 'stockOnly' | 'fundLoading' | 'fundNoKey' | 'fundNone' | 'fundQuota' | 'fundFailed';
};

export type LayerContext = {
    points: readonly IndPoint[];      // daily, whole stored history
    basis: Basis;
    withholding: number;
    dividends: readonly DividendMarker[];
    splits: readonly SplitMarker[];
    isFund: boolean;
    /** Daily points of reference symbols (beta, RS), by symbol. */
    refs?: Readonly<Record<string, readonly IndPoint[] | null | undefined>>;
    /** The first date shown (VWAP's default anchor, the volume profile's window, RS's start at 1). */
    from: string;
    /** R76: the stock's quarterly fundamentals; undefined while not loaded yet. */
    fundamentals?: FundamentalsResult;
};

const FUND_EMPTY = { fund: 'stockOnly', 'no-key': 'fundNoKey', 'no-data': 'fundNone', quota: 'fundQuota', failed: 'fundFailed' } as const;

const pays = (c: LayerContext) => c.isFund || c.dividends.length > 0;

/** One layer's lines over the whole history (the chart keeps the dates it shows). */
export function computeLayer(setting: LayerSetting, c: LayerContext): LayerOut {
    const def = LAYER_BY_KIND.get(setting.kind);
    const base: LayerOut = { uid: setting.uid, kind: setting.kind, where: def?.where ?? 'pane', lines: [] };
    if (!def) return base;
    const pr = paramsOf(setting);
    const dates = c.points.map((p) => p.date);
    const v = valuesOf(c.points, c.basis);
    const price = c.points.map((p) => p.price);
    const line = (key: string, arr: readonly number[], extra: Partial<LayerLine> = {}): LayerLine => ({ key, data: toSeries(dates, arr), ...extra });
    if (def.volume && !hasVolume(c.points)) return { ...base, empty: 'noVolume' };
    if (def.stock && c.isFund) return { ...base, empty: 'stockOnly' };
    if (def.payer && !pays(c)) return { ...base, empty: 'payerOnly' };
    let fund: FundamentalSeries | null = null;
    if (def.fundamentals) {
        if (!c.fundamentals) return { ...base, empty: 'fundLoading' };
        if (!c.fundamentals.ok) return { ...base, empty: FUND_EMPTY[c.fundamentals.reason] };
        fund = c.fundamentals.series;
    }
    let out: LayerOut;
    switch (setting.kind) {
        case 'sma': out = { ...base, lines: [line('sma', smaArr(v, pr.n))] }; break;
        case 'ema': out = { ...base, lines: [line('ema', emaArr(v, pr.n))] }; break;
        case 'range52': { const r = rangeArr(v, pr.n); out = { ...base, lines: [line('hi', r.hi, { style: 'dashed' }), line('lo', r.lo, { style: 'dashed' })] }; break; }
        case 'bollinger': { const b = bollingerArr(v, pr.n, pr.k); out = { ...base, lines: [line('up', b.up, { style: 'dotted' }), line('mid', b.mid), line('lo', b.lo, { style: 'dotted' })] }; break; }
        case 'vwap': {
            const anchor = (pr as Record<string, unknown>).anchor as string | undefined ?? c.from;
            const scale = c.basis === 'price' ? null : v.map((x, i) => x / price[i]);
            const w = anchoredVwapArr(c.points, anchor);
            out = { ...base, lines: [line('vwap', scale ? w.map((x, i) => x * scale[i]) : w)] };
            break;
        }
        case 'vprofile': out = { ...base, lines: [], profile: volumeProfile(c.points.filter((p) => p.date >= c.from), pr.bins) }; break;
        case 'drawdown': out = { ...base, format: 'pct', lines: [line('dd', drawdownArr(v), { kind: 'area' })] }; break;
        case 'rollret': out = { ...base, format: 'pct', lines: [line('ret', rollingReturnArr(v, pr.n))], levels: [0] }; break;
        case 'rollvol': out = { ...base, format: 'pct', lines: [line('vol', rollingVolArr(v, pr.n))] }; break;
        case 'ttmyield': out = { ...base, format: 'pct', lines: [line('yield', ttmYieldArr(c.points, c.dividends, c.splits, c.withholding))] }; break;
        case 'volume': out = { ...base, format: 'vol', lines: [{ key: 'volume', kind: 'histogram', data: c.points.map((p, i) => ({ time: p.date, value: p.volume ?? 0, up: i === 0 || p.price >= c.points[i - 1].price })).filter((p) => p.value > 0) }] }; break;
        case 'obv': out = { ...base, format: 'vol', lines: [line('obv', obvArr(c.points))] }; break;
        case 'rsi': out = { ...base, format: 'num', lines: [line('rsi', rsiArr(v, pr.n))], levels: [30, 70] }; break;
        case 'macd': { const m = macdArr(v, pr.fast, pr.slow, pr.signal); out = { ...base, format: 'num', lines: [line('hist', m.hist, { kind: 'histogram' }), line('dif', m.dif), line('dea', m.dea, { colorIndex: 1 })], levels: [0] }; break; }
        case 'atr': out = { ...base, format: 'num', lines: [line('atr', atrArr(c.points, pr.n))] }; break;
        case 'logchannel': {
            const ch = logChannelArr(v);
            out = { ...base, lines: [line('up2', ch.up2, { style: 'dotted' }), line('up1', ch.up1, { style: 'dashed' }), line('mid', ch.mid), line('lo1', ch.lo1, { style: 'dashed' }), line('lo2', ch.lo2, { style: 'dotted' })] };
            break;
        }
        case 'dev200': out = { ...base, format: 'pct', lines: [line('dev', deviationArr(v, pr.n))], levels: [0] }; break;
        case 'pctile': out = { ...base, format: 'pct', lines: [line('pct', percentileArr(v, pr.years * 252))], levels: [20, 80] }; break;
        case 'ddays': out = { ...base, format: 'num', lines: [line('days', drawdownDaysArr(v), { kind: 'area' })] }; break;
        case 'sharpe': out = { ...base, format: 'num', lines: [line('sharpe', rollingSharpeArr(v, pr.n))], levels: [0] }; break;
        case 'beta':
        case 'rs': {
            const ref = c.refs?.[pr.ref!];
            if (!ref) return { ...base, empty: 'loading' };
            const refV = alignTo(dates, ref.map((p) => ({ date: p.date, value: valuesOf([p], c.basis)[0] })));
            out = setting.kind === 'beta'
                ? { ...base, format: 'num', lines: [line('beta', rollingBetaArr(v, refV, pr.n))], levels: [1] }
                : { ...base, format: 'ratio', lines: [{ key: 'rs', data: rebaseTo(toSeries(dates, ratioArr(v, refV)).filter((p) => p.time >= c.from), 1) }], levels: [1] };
            break;
        }
        case 'dist': out = { ...base, format: 'num', lines: [{ key: 'dist', kind: 'histogram', data: distributionAmounts(c.dividends, c.splits) }] }; break;
        // R76: on the split-adjusted close, whatever the line type (a P/E of the after-tax line would mean nothing)
        case 'pe': out = { ...base, format: 'num', lines: [line('pe', peTtmArr(c.points, fund!.eps))] }; break;
        case 'shares': out = { ...base, format: 'vol', lines: [line('shares', sharesArr(dates, fund!.shares))] }; break;
        case 'revenue': out = { ...base, format: 'money', lines: [line('revenue', revenueTtmArr(dates, fund!.revenue))] }; break;
        case 'dps': out = { ...base, format: 'num', lines: [line('dps', dpsTtmArr(c.points, c.dividends, c.splits))] }; break;
        default: return base;
    }
    if (!out.profile && out.lines.every((l) => l.data.length === 0)) return { ...out, empty: 'short' };
    return out;
}

/** The values of a layer's lines on the dates shown (a week or month: its last session), from `from` on. */
export function sampleOn(out: LayerOut, shown: readonly string[], interval: Interval = 'day'): LayerOut {
    if (!shown.length) return { ...out, lines: out.lines.map((l) => ({ ...l, data: [] })) };
    const set = new Set(shown);
    const first = shown[0];
    const key = interval === 'week' ? weekKey : interval === 'month' ? (d: string) => d.slice(0, 7) : null;
    return {
        ...out,
        lines: out.lines.map((l) => {
            // distributions are drawn on their ex-dates whatever the interval
            if (out.kind === 'dist') return { ...l, data: l.data.filter((p) => p.time >= first) };
            // R71 (B275): a week's or month's volume is the sum of its sessions, drawn on the period's last session
            if (out.kind === 'volume' && key) {
                const sums = new Map<string, { value: number; up: boolean }>();
                for (const p of l.data) {
                    if (p.time < first) continue;
                    const k = key(p.time);
                    const cur = sums.get(k);
                    sums.set(k, { value: (cur?.value ?? 0) + p.value, up: p.up ?? true });
                }
                return { ...l, data: shown.filter((d) => sums.has(key(d))).map((d) => ({ time: d, ...sums.get(key(d))! })) };
            }
            return { ...l, data: l.data.filter((p) => set.has(p.time)) };
        }),
    };
}

// ---- what the menu and the labels show ----

/** R76: whether the chosen layers need the stock's fundamentals from Alpha Vantage. */
export const needsFundamentals = (layers: readonly LayerSetting[]) => layers.some((l) => LAYER_BY_KIND.get(l.kind)?.fundamentals);

/** Kinds allowed in compare mode, one line per symbol (B265). */
export const COMPARE_KINDS = LAYERS.filter((d) => d.compare).map((d) => d.kind);

/** The reference symbols the chosen layers need (beta, RS), each once. */
export function refsNeeded(layers: readonly LayerSetting[]): string[] {
    const out = new Set<string>();
    for (const l of layers) if (LAYER_BY_KIND.get(l.kind)?.ref) out.add(paramsOf(l).ref!);
    return [...out];
}

/** A layer's parameters as a pane label shows them: "200", "12, 26, 9", "252 · SPY". */
export function paramText(setting: Pick<LayerSetting, 'kind' | 'params'>): string {
    const def = LAYER_BY_KIND.get(setting.kind);
    const pr = paramsOf(setting);
    const parts = (def?.params ?? []).map((p) => String(pr[p.key]));
    if (pr.ref) parts.push(pr.ref);
    return parts.join(', ');
}

export type WatchLayerInput = Omit<LayerContext, 'from'> & {
    /** The dates the chart shows (its weeks' or months' last sessions on a weekly or monthly chart). */
    shown: readonly string[];
    interval: Interval;
    /** The main line's rebase factor in the window (lib/chart/series.ts rebase): main-chart lines are multiplied by it
     *  so an SMA of the after-tax line sits on that line. 1 for the price. */
    scale: number;
    /** Whether the main chart shows the price (the volume profile's bins are prices). */
    priceShown: boolean;
};

/** Every chosen layer, worked out on the whole history and cut to the dates shown. Grid mode draws none. */
export function watchLayers(settings: readonly LayerSetting[], c: WatchLayerInput): LayerOut[] {
    const from = c.shown[0] ?? '';
    return settings.filter((s) => LAYER_BY_KIND.has(s.kind)).map((s) => {
        const tail = c.points.at(-1);
        // IEX ticks do not carry consolidated volume. An incomplete OHLC also cannot supply ATR.
        const confirmedOnly = tail?.provisional && (LAYER_BY_KIND.get(s.kind)?.volume ||
            (s.kind === 'atr' && tail.provisional === 'price'));
        const out = computeLayer(s, { ...c, points: confirmedOnly ? c.points.slice(0, -1) : c.points, from });
        if (out.kind === 'vprofile' && !c.priceShown && !out.empty) return { ...out, profile: undefined, empty: 'priceOnly' as const };
        const cut = sampleOn(out, c.shown, c.interval);
        if (cut.where !== 'main' || c.scale === 1) return cut;
        return { ...cut, lines: cut.lines.map((l) => ({ ...l, data: l.data.map((p) => ({ ...p, value: p.value * c.scale })) })) };
    });
}

/** Compare mode (B265): drawdown and rolling return / volatility only, one line per symbol on the after-tax line. */
export function compareLayers(settings: readonly LayerSetting[], series: readonly { symbol: string; points: readonly IndPoint[]; shown: readonly string[] }[], interval: Interval): LayerOut[] {
    return settings.filter((s) => COMPARE_KINDS.includes(s.kind)).map((s) => {
        const lines: LayerLine[] = [];
        let format: LayerOut['format'];
        let levels: number[] | undefined;
        series.forEach((x, i) => {
            const one = sampleOn(computeLayer(s, { points: x.points, basis: 'post', withholding: 0, dividends: [], splits: [], isFund: false, from: x.shown[0] ?? '' }), x.shown, interval);
            format = one.format;
            levels = one.levels;
            for (const l of one.lines) lines.push({ ...l, key: x.symbol, kind: 'line', colorIndex: i });
        });
        const out: LayerOut = { uid: s.uid, kind: s.kind, where: 'pane', lines, format, levels };
        return lines.every((l) => l.data.length === 0) ? { ...out, empty: 'short' } : out;
    });
}

/** A layer with something to draw in its own pane. */
export const drawsPane = (o: LayerOut) => o.where === 'pane' && !o.empty && o.lines.some((l) => l.data.length > 0);

/** R79 (data window): each line's value on a date, or null where the line has no point that day. */
export function layerValuesAt(out: LayerOut, time: string): { key: string; value: number | null }[] {
    return out.lines.map((l) => {
        let lo = 0;
        let hi = l.data.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (l.data[m].time < time) lo = m + 1; else hi = m; }
        return { key: l.key, value: l.data[lo]?.time === time ? l.data[lo].value : null };
    });
}

export const formatLayerValue = (v: number, f: LayerOut['format']) => {
    if (f === 'pct') return `${v.toFixed(2)}%`;
    if (f === 'vol') { const a = Math.abs(v); return a >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(0); }
    if (f === 'ratio') return v.toFixed(4);
    return v.toFixed(2);
};
