'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { ArrowDown, ArrowUp, ChevronDown, ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, List } from 'lucide-react';
import SheetPopover from '@/components/ui/sheet-popover';
import { GRID_RANGES, GRID_SIZES, GRID_SORTS, INDEX_SOURCES, isGridRange, isGridSort, parseSource, type GridLine, type GridRange, type GridSize, type GridSort, type IndexSource } from '@/lib/chart/grid';
import type { GridSettings } from '@/lib/chart/watch-layout';
import type { GridMenu, GridPage } from '@/lib/market/grid';
import { shortcutFor } from '@/lib/chart/shortcuts';
import { useNarrow } from '@/hooks/useNarrow';
import { getGridPage } from '@/lib/background/client';
import { useWatchMarket } from '@/hooks/useWatchMarket';
import { projectCell } from '@/lib/chart/live';
import { lastCompleteSession } from '@/lib/market/freshness';
import { QuoteBadge } from '@/components/chart/WatchQuote';
import { cn } from '@/lib/utils';

const GridCellChart = dynamic(() => import('@/components/chart/GridCellChart'), {
    ssr: false,
    loading: () => <div className="h-full animate-pulse rounded bg-hover/60" aria-busy="true" />,
});

/** While a source is filling, the grid asks again this often (through /api/background). */
export const GRID_POLL_MS = 8_000;

const pct = (x: number | null | undefined, digits = 1) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : `${x > 0 ? '+' : ''}${(x * 100).toFixed(digits)}%`);
const money = (x: number | null) => (x === null ? '—' : x >= 1000 ? x.toFixed(0) : x.toFixed(2));


export type GridViewProps = {
    settings: GridSettings;
    onSettings: (patch: Partial<GridSettings>) => void;
    line: GridLine;
    /** A stock page's grid: the fund's own holdings, no source menu. */
    fixedSource?: string;
    height: number;
    full: boolean;
    /** A click on a cell: the single chart of that symbol. */
    onOpen: (symbol: string) => void;
    /** Tests: the page reader. */
    load?: (query: unknown) => Promise<GridPage | null>;
    /** R80: the page a link asked for (from 0), and each page turned to, for the address bar. */
    initialPage?: number;
    onPage?: (page: number) => void;
};

/** R73: "Lots of Charts". 2×2, 3×3 or 4×4 small charts of a source's symbols, one page at a time, ordered by the period
 *  table (market_period_stats); ← → turn pages. Only the page shown carries bars. */
export default function GridView({ settings, onSettings, line, fixedSource, height, full, onOpen, load = getGridPage, initialPage = 0, onPage }: GridViewProps) {
    const t = useTranslations('Watch.grid');
    const narrow = useNarrow();
    const source = fixedSource ?? settings.source;
    const range: GridRange = isGridRange(settings.range) ? settings.range : '1y';
    const sort: GridSort = isGridSort(settings.sort) ? settings.sort : 'ret';
    const size: GridSize = narrow ? 2 : settings.size;
    // A new source, range, order or size starts at the first page
    const key = `${source}|${range}|${sort}|${settings.dir}|${size}|${line}`;
    const [at, setAt] = useState({ key, page: initialPage });
    const page = at.key === key ? at.page : 0;
    const setPage = useCallback((p: number) => setAt({ key, page: p }), [key]);
    const onPageRef = useRef(onPage);
    onPageRef.current = onPage;
    useEffect(() => { onPageRef.current?.(page); }, [page]);
    // Keep navigation bounds while a request is pending, but never display the old
    // cells under a new page number, source, range or sort order.
    const [loaded, setLoaded] = useState<{ key: string; result: GridPage } | null>(null);
    const current = loaded?.key === key ? loaded.result : null;
    const data = current?.page === page ? current : null;
    const [failed, setFailed] = useState(false);
    const [loading, setLoading] = useState(true);
    const seq = useRef(0);

    const fetchPage = useCallback((p: number) => {
        const id = ++seq.current;
        setLoading(true);
        load({ source, range, sort, dir: settings.dir, size, line, page: p }).then((d) => {
            if (id !== seq.current) return;
            setFailed(!d);
            if (d) { setLoaded({ key, result: d }); if (d.page !== p) setPage(d.page); }
        }, () => { if (id === seq.current) setFailed(true); }).finally(() => { if (id === seq.current) setLoading(false); });
    }, [load, source, range, sort, settings.dir, size, line, setPage, key]);

    // Reads go through /api/background (lib/background/client.ts), so asking from an effect is allowed (no server action)
    useEffect(() => { fetchPage(page); }, [fetchPage, page]);

    // While the source fills in the background, ask again now and then so "ready n / N" and the cells grow (B282)
    useEffect(() => {
        if (!data?.filling) return;
        const timer = setTimeout(() => fetchPage(page), GRID_POLL_MS);
        return () => clearTimeout(timer);
    }, [data, fetchPage, page]);

    const feed = useWatchMarket(data?.cells.map(c => c.symbol) ?? [], 'grid');
    const tl = useTranslations('Watch.live');
    const due = feed.clock ? lastCompleteSession(new Date(feed.clock.ms)) : '';
    const firstExpected = useRef('');
    useEffect(() => {
        if (!due) return;
        if (firstExpected.current && firstExpected.current !== due) fetchPage(page);
        firstExpected.current = due;
    }, [due, fetchPage, page]);

    const behind = !!due && data?.cells.some(c => (c.points.at(-1)?.t ?? c.asOf ?? due) < due);
    useEffect(() => {
        if (!behind || data?.filling) return;
        const timer = setInterval(() => fetchPage(page), 5 * 60_000);
        return () => clearInterval(timer);
    }, [behind, data?.filling, fetchPage, page]);

    const pages = current?.pages ?? 1;
    const go = useCallback((p: number) => setPage(Math.min(Math.max(0, p), pages - 1)), [pages, setPage]);

    // ← → page, Home / End first and last (lib/chart/shortcuts.ts); never while typing
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const a = shortcutFor(e);
            if (a === 'pagePrev') { e.preventDefault(); go(page - 1); }
            else if (a === 'pageNext') { e.preventDefault(); go(page + 1); }
            else if (a === 'pageFirst') { e.preventDefault(); go(0); }
            else if (a === 'pageLast') { e.preventDefault(); go(pages - 1); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [go, page, pages]);

    const per = size * size;
    const total = data?.total ?? 0;
    const first = total ? page * per + 1 : 0;
    const last = Math.min(total, (page + 1) * per);
    // Cell height: the panel's chart height split into rows (taller in full screen)
    const rows = size;
    const cellChart = full ? Math.max(90, Math.floor((height - 40) / rows) - 46) : size === 2 ? 210 : size === 3 ? 150 : 110;
    const hasWeight = !!data && data.cells.some((c) => c.weight !== null);

    return (
        <div className="flex flex-col gap-2" data-grid>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[12px]" data-grid-toolbar>
                {fixedSource ? (
                    <span className="text-muted-foreground" data-grid-source={fixedSource}>{t('fundHoldings', { etf: parseSource(fixedSource)?.kind === 'etf' ? (parseSource(fixedSource) as { etf: string }).etf : '' })}</span>
                ) : (
                    <SourceMenu source={source} menu={data?.menu ?? null} onChange={(s) => onSettings({ source: s })} />
                )}
                <div className="ms-auto flex flex-wrap items-center gap-x-2 gap-y-1">
                    <div className="flex flex-wrap gap-0.5" role="group" aria-label={t('rangeLabel')}>
                        {GRID_RANGES.map((r) => (
                            <button key={r} type="button" onClick={() => onSettings({ range: r })} aria-pressed={range === r}
                                className={cn('btn h-7 px-2', range === r ? 'btn-primary' : 'btn-ghost')}>{t(`ranges.${r}`)}</button>
                        ))}
                    </div>
                    <label className="flex items-center gap-1">
                        <span className="text-faint">{t('sortLabel')}</span>
                        <select value={sort} onChange={(e) => onSettings({ sort: e.target.value })} className="h-7 rounded-md border border-input bg-transparent px-1.5" data-grid-sort>
                            {GRID_SORTS.filter((s) => s !== 'weight' || hasWeight || sort === 'weight').map((s) => <option key={s} value={s}>{t(`sorts.${s}`)}</option>)}
                        </select>
                    </label>
                    <button type="button" className="btn btn-ghost h-7 border border-line px-1.5" onClick={() => onSettings({ dir: settings.dir === 'asc' ? 'desc' : 'asc' })}
                        aria-label={settings.dir === 'asc' ? t('asc') : t('desc')} title={settings.dir === 'asc' ? t('asc') : t('desc')} data-grid-dir={settings.dir}>
                        {settings.dir === 'asc' ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}
                    </button>
                    {!narrow && (
                        <div className="flex gap-0.5" role="group" aria-label={t('sizeLabel')}>
                            {GRID_SIZES.map((n) => (
                                <button key={n} type="button" onClick={() => onSettings({ size: n })} aria-pressed={settings.size === n}
                                    className={cn('btn h-7 px-2', settings.size === n ? 'btn-primary' : 'btn-ghost')}>{n}×{n}</button>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {data && data.total > data.ready && !data.error && (
                <p className="text-[12px] text-muted-foreground" data-grid-progress>
                    {t('ready', { ready: data.ready.toLocaleString(), total: data.total.toLocaleString() })}{data.filling ? ` · ${t('filling')}` : ` · ${t('notFilling')}`}
                </p>
            )}

            {data?.error ? (
                <p className="grid place-items-center text-center text-[13px] text-warn" style={{ minHeight: 160 }} data-grid-error={data.error}>{t(`errors.${data.error}`)}</p>
            ) : failed && !data ? (
                <p className="grid place-items-center text-[13px] text-faint" style={{ minHeight: 160 }}>{t('loadFailed')}</p>
            ) : data && data.total === 0 ? (
                <p className="grid place-items-center text-[13px] text-faint" style={{ minHeight: 160 }} data-grid-empty>{t('empty')}</p>
            ) : (
                <ul className={cn('grid gap-2', loading && 'opacity-80')} style={{ gridTemplateColumns: `repeat(${size}, minmax(0, 1fr))` }} data-grid-cells={data?.cells.length ?? 0} aria-busy={loading}>
                    {(data?.cells ?? []).map((stored) => {
                        const asOf = stored.points.at(-1)?.t ?? stored.asOf;
                        const q = feed.current[stored.symbol];
                        const c = feed.clock ? projectCell(stored, range, q, feed.clock) : stored;
                        const partial = c !== stored && !q?.ohl;
                        const ret = c.stats ? (line === 'pre' ? c.stats.retPre : line === 'price' ? c.stats.retPrice : c.stats.ret) : null;
                        const hi = c.stats ? (line === 'pre' ? c.stats.hiPre : line === 'price' ? c.stats.hiPrice : c.stats.hi) : null;
                        return (
                            <li key={c.symbol}>
                                <button type="button" onClick={() => onOpen(c.symbol)} data-grid-cell={c.symbol} aria-label={t('open', { symbol: c.symbol })}
                                    className="flex w-full flex-col gap-1 rounded-lg border border-line bg-card p-2 text-left hover:border-faint">
                                    <span className="flex w-full flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12.5px]">
                                        <span className="mono font-bold">{c.symbol}</span>
                                        <span className="mono">{money(c.lastClose)}</span>
                                        {asOf && <QuoteBadge feed={feed} symbol={c.symbol} date={asOf} blocked={!!q && q.day === feed.clock?.day && asOf < q.day && stored === c} />}
                                        <span className={cn('mono', ret === null ? 'text-faint' : ret >= 0 ? 'text-up' : 'text-down')}>{pct(ret)}</span>
                                        {c.weight !== null && <span className="text-[11px] text-faint">{t('weight', { w: c.weight.toFixed(2) })}</span>}
                                        <span className="ms-auto text-[11px] text-faint">{c.ready ? t('fromHigh', { v: pct(hi, 0) }) : t('pending')}</span>
                                    </span>
                                    <span className="block w-full" style={{ height: cellChart }}>
                                        {c.points.length > 1 ? <GridCellChart points={c.points} line={line} partial={partial} height={cellChart} /> : (
                                            <span className="grid h-full place-items-center text-[12px] text-faint">{c.ready ? t('short') : t('pending')}</span>
                                        )}
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                    {/* 12-17 test report N-7: placeholders the size of a cell (header row + chart), visible on the dark card */}
                    {(!data || (loading && data.cells.length === 0)) && Array.from({ length: per }, (_, i) => (
                        <li key={i} data-grid-skeleton aria-hidden="true" className="flex flex-col gap-1 rounded-lg border border-line bg-card p-2">
                            <span className="h-[18px] w-2/3 animate-pulse rounded bg-hover" />
                            <span className="block w-full animate-pulse rounded bg-hover" style={{ height: cellChart }} />
                        </li>
                    ))}
                </ul>
            )}

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-faint">
                <span>{tl('gridNote')}</span>
                <span>{t('foot', { line: t(`lines.${line}`) })}</span>
                {!!data?.skipped && <span data-grid-skipped>{t('skipped', { n: data.skipped })}</span>}
                {data?.holdingsAsOf && <span>{t('holdingsAsOf', { date: data.holdingsAsOf })}</span>}
                <nav className="ms-auto flex items-center gap-1" aria-label={t('pagesLabel')} data-grid-pager>
                    <button type="button" className="btn btn-ghost h-7 px-1.5" onClick={() => go(0)} disabled={page === 0} aria-label={t('firstPage')}><ChevronFirst className="size-3.5" /></button>
                    <button type="button" className="btn btn-ghost h-7 px-1.5" onClick={() => go(page - 1)} disabled={page === 0} aria-label={t('prevPage')}><ChevronLeft className="size-3.5" /></button>
                    <span className="text-muted-foreground" data-grid-range-shown>{!data && !failed ? t('loadingRange') : t('shown', { first, last, total })}</span>
                    <button type="button" className="btn btn-ghost h-7 px-1.5" onClick={() => go(page + 1)} disabled={page >= pages - 1} aria-label={t('nextPage')}><ChevronRight className="size-3.5" /></button>
                    <button type="button" className="btn btn-ghost h-7 px-1.5" onClick={() => go(pages - 1)} disabled={page >= pages - 1} aria-label={t('lastPage')}><ChevronLast className="size-3.5" /></button>
                </nav>
            </div>
        </div>
    );
}

/** The source dropdown: index constituents (through an ETF's holdings), a basket fund's or any US ETF's holdings, the
 *  user's holdings, starred watchlist and named lists. On Starter the index and ETF rows are greyed out (B286). */
export function SourceMenu({ source, menu, onChange }: { source: string; menu: GridMenu | null; onChange: (s: string) => void }) {
    const t = useTranslations('Watch.grid');
    const [open, setOpen] = useState(false);
    const [etf, setEtf] = useState('');
    const starter = menu?.plan === 'starter';
    const pick = (s: string) => { onChange(s); setOpen(false); };
    const label = useSourceLabel(menu)(source);
    const row = (value: string, text: string, disabled = false) => (
        <li key={value}>
            <button type="button" role="menuitemradio" aria-checked={value === source} disabled={disabled} data-source={value}
                onClick={() => pick(value)} title={disabled ? t('needsPower') : undefined}
                className={cn('flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50', value === source && 'bg-hover font-semibold')}>
                {text}
            </button>
        </li>
    );
    const submit = (e: FormEvent) => {
        e.preventDefault();
        const s = etf.trim().toUpperCase();
        if (/^[A-Z][A-Z0-9.-]{0,9}$/.test(s)) pick(`etf:${s}`);
        setEtf('');
    };
    return (
        <SheetPopover open={open} onOpenChange={setOpen} title={t('sourceButton', { source: label })} align="start" className="max-h-[70vh] w-80 overflow-auto p-1.5" data={{ 'source-menu': true }}
            trigger={(
                <button type="button" className="btn btn-ghost h-8 gap-1.5 border border-line px-2.5" data-source-button={source} aria-label={t('sourceButton', { source: label })}>
                    <List className="size-3.5" aria-hidden />
                    <span className="max-w-60 truncate text-[12.5px]">{label}</span>
                    <ChevronDown className="size-3.5 text-faint" aria-hidden />
                </button>
            )}>
                <p className="px-2.5 pb-0.5 pt-1 text-[12px] font-semibold">{t('groups.index')}</p>
                <ul role="menu" className="flex flex-col">
                    {(Object.keys(INDEX_SOURCES) as IndexSource[]).map((k) => {
                        const n = menu?.indexCounts[k];
                        return row(k, `${t(`index.${k}`)}${n ? ` · ${n.toLocaleString()}` : ''}`, starter);
                    })}
                </ul>
                <p className="px-2.5 pb-0.5 pt-2 text-[12px] font-semibold">{t('groups.fund')}</p>
                <ul role="menu" className="flex flex-col">
                    {(menu?.basket ?? []).map((s) => row(`etf:${s}`, t('fundRow', { etf: s }), starter))}
                </ul>
                <form onSubmit={submit} className="flex items-center gap-1 px-2.5 py-1">
                    <input value={etf} onChange={(e) => setEtf(e.target.value)} maxLength={10} disabled={starter} aria-label={t('anyEtf')} placeholder={t('anyEtfPlaceholder')}
                        className="h-7 w-28 rounded-md border border-input bg-transparent px-2 uppercase disabled:opacity-50" />
                    <button type="submit" className="btn btn-ghost h-7 px-2" disabled={starter}>{t('anyEtf')}</button>
                </form>
                {starter && <p className="px-2.5 pb-1 text-[11.5px] text-warn" data-needs-power>{t('needsPowerNote')}</p>}
                <p className="px-2.5 pb-0.5 pt-2 text-[12px] font-semibold">{t('groups.held')}</p>
                <ul role="menu" className="flex flex-col">{row('held', t('held'))}</ul>
                <p className="px-2.5 pb-0.5 pt-2 text-[12px] font-semibold">{t('groups.watch')}</p>
                <ul role="menu" className="flex flex-col">
                    {row('star', t('star'))}
                    {(menu?.lists ?? []).map((l) => row(`list:${l.id}`, `${l.name} · ${l.count}`))}
                </ul>
        </SheetPopover>
    );
}

/** The source's name as the menu shows it. */
export function useSourceLabel(menu: GridMenu | null): (source: string) => string {
    const t = useTranslations('Watch.grid');
    return (source) => {
        const s = parseSource(source);
        if (!s) return t('star');
        switch (s.kind) {
            case 'index': return t(`index.${s.key}`);
            case 'etf': return t('fundRow', { etf: s.etf });
            case 'held': return t('held');
            case 'star': return t('star');
            case 'list': return menu?.lists.find((l) => l.id === s.id)?.name ?? t('list');
        }
    };
}
