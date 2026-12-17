// R80: the watch page's view in its address: /market?s=QQQ,QQQI&mode=compare&range=5y&iv=day&line=post, the grid
// with &src=iwm&sort=ret&dir=desc&p=3. A link opens that view and leaves user_prefs.watchLayout as it was; a value
// that isn't valid is ignored on its own (the rest of the link still applies). Pure, for the server and the browser.

import { parseWatchLayout, type WatchLayout } from '@/lib/chart/watch-layout';
import { isGridRange } from '@/lib/chart/grid';

export type ViewQuery = Record<string, string | string[] | undefined>;
export const VIEW_KEYS = ['s', 'mode', 'range', 'iv', 'line', 'src', 'sort', 'dir', 'p'] as const;
const MAX_PAGE = 10_000;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.slice(0, 200);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What a layout shows: no compared symbols means the page's defaults (QQQI, QQQ and the basket), no single symbol
 *  the first compared one. The address always names the symbols, the stored layout may not. */
function shown(l: WatchLayout, defaults: readonly string[]): WatchLayout {
    const compare = l.compare.length ? l.compare : defaults.slice(0, 4);
    return { ...l, compare: [...compare], symbol: l.symbol ?? compare[0] ?? null };
}

/** Applies one field and keeps it only when the layout check lets exactly that value through. */
function tryField<K extends keyof WatchLayout>(l: WatchLayout, key: K, value: WatchLayout[K]): WatchLayout {
    const next = parseWatchLayout({ ...l, [key]: value });
    return next && same(next[key], value) ? next : l;
}

/** The layout a link asks for on top of the stored one, its grid page (from 0), and whether the link shows a view other
 *  than the stored one (then nothing done on the page is saved: the guide's "this time, look at this"). */
export function layoutFromQuery(base: WatchLayout, q: ViewQuery, defaults: readonly string[] = []): { layout: WatchLayout; page: number | null; fromUrl: boolean } {
    let l = base;
    const has = VIEW_KEYS.some((k) => one(q[k]) !== undefined);
    if (!has) return { layout: base, page: null, fromUrl: false };
    const mode = one(q.mode);
    if (mode) l = tryField(l, 'mode', mode as WatchLayout['mode']);
    const s = one(q.s);
    if (s) {
        const symbols = s.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
        if (l.mode === 'compare') l = tryField(l, 'compare', symbols.slice(0, 4));
        else if (symbols.length === 1) l = tryField(l, 'symbol', symbols[0]);
    }
    // On the grid "range" is the grid's own period (B308: mode=grid&range=10y)
    const range = one(q.range);
    if (range && l.mode === 'grid') { if (isGridRange(range)) l = tryField(l, 'grid', { ...l.grid, range }); }
    else if (range) l = tryField(l, 'range', range as WatchLayout['range']);
    const iv = one(q.iv);
    if (iv) l = tryField(l, 'interval', iv as WatchLayout['interval']);
    const line = one(q.line);
    if (line) l = tryField(l, 'line', line as WatchLayout['line']);
    for (const [param, key] of [['src', 'source'], ['sort', 'sort'], ['dir', 'dir']] as const) {
        const v = one(q[param]);
        if (v) l = tryField(l, 'grid', { ...l.grid, [key]: v });
    }
    const p = Number(one(q.p));
    const page = Number.isInteger(p) && p >= 1 && p <= MAX_PAGE ? p - 1 : null;
    // The page writes its own view into the address (replaceState), so a reload or the browser's back button brings back
    // an address that only repeats the stored layout: that is not "a link to another view", and the changes made after it
    // are saved as usual (review of batch 11: after one reload the watch page stopped remembering anything).
    return { layout: l, page, fromUrl: !same(shown(l, defaults), shown(base, defaults)) };
}

/** The address of a view on /market (the query string, without "?"). */
export function queryOf(l: WatchLayout, opts: { symbols: string[]; page?: number }): string {
    const q = new URLSearchParams();
    if (l.mode !== 'grid' && opts.symbols.length) q.set('s', opts.symbols.join(','));
    q.set('mode', l.mode);
    if (l.mode === 'grid') {
        q.set('range', l.grid.range);
        q.set('src', l.grid.source);
        q.set('sort', l.grid.sort);
        q.set('dir', l.grid.dir);
        if (opts.page) q.set('p', String(opts.page + 1));
    } else {
        q.set('range', l.range);
        q.set('iv', l.interval);
        q.set('line', l.line);
    }
    return q.toString().replace(/%2C/g, ',');
}

/** A saved view (a note's `view`): a /market or a stock page's watch address, nothing else, at most 300 characters. */
export function parseView(v: unknown): string | null {
    if (typeof v !== 'string' || v.length > 300) return null;
    return /^\/(market|stocks\/[A-Z][A-Z0-9.-]{0,9})\?[A-Za-z0-9=&,._%:-]*$/.test(v) ? v : null;
}
