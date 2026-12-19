// R68: the watch page's remembered state (user_prefs.watchLayout): the mode, range, interval, line type, the symbols
// on /market, and (R69 on) the layers and their parameters, the grid's source and order, the markers shown. Pure, for
// the browser and the server alike. The server keeps only what parseWatchLayout lets through, at most 8 KB.

import { WATCH_RANGES, type Basis, type WatchRange } from '@/lib/chart/spec';
import type { Interval } from '@/lib/chart/series';

export const WATCH_MODES = ['single', 'compare', 'grid', 'gallery'] as const;
export type WatchMode = (typeof WATCH_MODES)[number];
export const isWatchMode = (v: unknown): v is WatchMode => typeof v === 'string' && (WATCH_MODES as readonly string[]).includes(v);

export type WatchRangeKey = WatchRange | '1d';
export const WATCH_RANGE_KEYS: WatchRangeKey[] = ['1d', ...WATCH_RANGES];

/** One layer on the chart (R69): `uid` tells two of the same kind apart (SMA 50 and SMA 200). */
export type LayerSetting = { uid: string; kind: string; params: Record<string, number | string> };

/** Where the grid's symbols come from (R73). */
export type GridSource = string; // 'qqq' | 'oef' | 'spy' | 'iwm' | 'etf:XYZ' | 'basket:XYZ' | 'held' | 'star' | 'list:<id>'
export type GridSettings = { source: GridSource; sort: string; dir: 'asc' | 'desc'; size: 2 | 3 | 4; range: string };

export type WatchLayout = {
    /** /market's mode; first visit: compare (what /market showed before R68). */
    mode: WatchMode;
    /** The stock page's watch view: single first. */
    stockMode: WatchMode;
    range: WatchRangeKey;
    interval: Interval;
    line: Basis;
    candles: boolean;
    /** /market's single-chart symbol and compared symbols (the first is the main one). Empty: QQQI, QQQ and the basket. */
    symbol: string | null;
    compare: string[];
    /** R74: A ÷ B when exactly two symbols are compared. */
    ratio: boolean;
    layers: LayerSetting[];
    grid: GridSettings;
    /** R79: event markers by kind, on unless false. */
    markers: Record<string, boolean>;
    dataWindow: boolean;
    magnet: boolean;
};

export const DEFAULT_GRID: GridSettings = { source: 'star', sort: 'ret', dir: 'desc', size: 3, range: '1y' };

export const DEFAULT_LAYOUT: WatchLayout = {
    mode: 'compare', stockMode: 'single', range: '1y', interval: 'day', line: 'post', candles: false,
    symbol: null, compare: [], ratio: false, layers: [], grid: DEFAULT_GRID, markers: {}, dataWindow: false, magnet: true,
};

export const MAX_LAYOUT_BYTES = 8 * 1024;
export const MAX_LAYERS = 40;
const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;
const KEY = /^[a-z][a-zA-Z0-9:._-]{0,40}$/;

const pick = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : fallback);
const sym = (v: unknown): string | null => {
    const s = typeof v === 'string' ? v.trim().toUpperCase() : '';
    return SYMBOL.test(s) ? s : null;
};

function parseLayers(v: unknown): LayerSetting[] {
    if (!Array.isArray(v)) return [];
    const out: LayerSetting[] = [];
    const seen = new Set<string>();
    for (const raw of v.slice(0, MAX_LAYERS)) {
        const r = raw as { uid?: unknown; kind?: unknown; params?: unknown } | null;
        if (!r || typeof r.uid !== 'string' || !KEY.test(r.uid) || typeof r.kind !== 'string' || !KEY.test(r.kind) || seen.has(r.uid)) continue;
        const params: Record<string, number | string> = {};
        if (r.params && typeof r.params === 'object') {
            for (const [k, x] of Object.entries(r.params as Record<string, unknown>).slice(0, 8)) {
                if (!KEY.test(k)) continue;
                if (typeof x === 'number' && Number.isFinite(x)) params[k] = x;
                else if (typeof x === 'string' && x.length <= 20) params[k] = x;
            }
        }
        seen.add(r.uid);
        out.push({ uid: r.uid, kind: r.kind, params });
    }
    return out;
}

function parseGrid(v: unknown): GridSettings {
    const g = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const source = typeof g.source === 'string' && /^[a-z]+(:[A-Za-z0-9._-]{1,40})?$/.test(g.source) ? g.source : DEFAULT_GRID.source;
    const sort = typeof g.sort === 'string' && KEY.test(g.sort) ? g.sort : DEFAULT_GRID.sort;
    const size = g.size === 2 || g.size === 3 || g.size === 4 ? g.size : DEFAULT_GRID.size;
    // R80: grid ranges start with a digit ('1y', '10y', '3m'); KEY (a letter first) dropped every one but 'mtd' / 'qtd' / 'ytd'
    const range = typeof g.range === 'string' && /^[a-z0-9]{2,6}$/.test(g.range) ? g.range : DEFAULT_GRID.range;
    return { source, sort, dir: g.dir === 'asc' ? 'asc' : 'desc', size, range };
}

/** What the server keeps of a layout the browser sent: unknown keys dropped, every value checked; null when it isn't
 *  an object or is over 8 KB as JSON. */
export function parseWatchLayout(raw: unknown): WatchLayout | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    let size = 0;
    try { size = JSON.stringify(raw).length; } catch { return null; }
    if (size > MAX_LAYOUT_BYTES) return null;
    const r = raw as Record<string, unknown>;
    const markers: Record<string, boolean> = {};
    if (r.markers && typeof r.markers === 'object') {
        for (const [k, v] of Object.entries(r.markers as Record<string, unknown>).slice(0, 20)) if (KEY.test(k) && typeof v === 'boolean') markers[k] = v;
    }
    return {
        mode: pick(r.mode, WATCH_MODES, DEFAULT_LAYOUT.mode),
        stockMode: pick(r.stockMode, WATCH_MODES, DEFAULT_LAYOUT.stockMode),
        range: r.range === '3y' ? '3y' : pick(r.range, WATCH_RANGE_KEYS, DEFAULT_LAYOUT.range), // Overview deep link, no new toolbar button
        interval: pick(r.interval, ['day', 'week', 'month'] as const, DEFAULT_LAYOUT.interval),
        line: pick(r.line, ['post', 'pre', 'price'] as const, DEFAULT_LAYOUT.line),
        candles: r.candles === true,
        symbol: sym(r.symbol),
        compare: Array.isArray(r.compare) ? [...new Set(r.compare.map(sym).filter((s): s is string => !!s))].slice(0, 4) : [],
        ratio: r.ratio === true,
        layers: parseLayers(r.layers),
        grid: parseGrid(r.grid),
        markers,
        dataWindow: r.dataWindow === true,
        magnet: r.magnet !== false,
    };
}

/** A stored layout (or nothing) read back, defaults filled in. */
export const layoutOrDefault = (raw: unknown): WatchLayout => parseWatchLayout(raw) ?? DEFAULT_LAYOUT;
