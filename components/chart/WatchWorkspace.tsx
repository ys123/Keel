'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { ChevronDown, Columns3, PanelRight, PenLine, GitCompareArrows, LayoutGrid, Maximize2, Minimize2, Square, X, type LucideIcon } from 'lucide-react';
import SheetPopover from '@/components/ui/sheet-popover';
import { PortalContainer } from '@/components/ui/portal-container';
import ChartBoundary from '@/components/chart/ChartBoundary';
import StatsTable from '@/components/chart/StatsTable';
import GridView from '@/components/chart/GridView';
import LayersMenu, { LayerInfo, LayerLegend, useLayerName } from '@/components/chart/LayersMenu';
import type { ChartLayer, DrawProps } from '@/components/chart/PriceChart';
import DrawToolbar from '@/components/chart/DrawToolbar';
import DataWindow, { ChartRow, type DataWindowControls, type DataWindowPoint } from '@/components/chart/DataWindow';
import MarkerMenu from '@/components/chart/MarkerMenu';
import ShortcutSheet from '@/components/chart/ShortcutSheet';
import ChartCaption from '@/components/chart/ChartCaption';
import WatchQuote, { QuoteControls } from '@/components/chart/WatchQuote';
import { useWatchMarket, useWatchSeries, type WatchFeed } from '@/hooks/useWatchMarket';
import SeasonalityCard from '@/components/chart/SeasonalityCard';
import { applyTemplate, markerShown, type WatchTemplate } from '@/lib/chart/watch-tools';
import { deleteWatchTemplate, saveWatchTemplate } from '@/lib/background/client';
import type { IndPoint } from '@/lib/chart/indicators';
import { drawingsOn, type DrawTool, type Drawing } from '@/lib/chart/drawings';
import { useDrawings, type DrawingsApi } from '@/hooks/useDrawings';
import { LAYER_BY_KIND, PANE_HEIGHT, compareLayers, drawsPane, needsFundamentals, paramsOf, watchLayers, type LayerOut } from '@/lib/chart/layers';
import type { FundamentalsResult, StoredFundamentals } from '@/lib/fundamentals/series';
import { hasVolume, valuesOf } from '@/lib/chart/indicators';
import WatchSessionBeacon from '@/components/chart/WatchSessionBeacon';
import {
    INTERVALS, MAX_COMPARE, compareSpec, ratioSpec, compareWindows, defaultInterval, watchSpec, type Basis, type WatchLabels, type WatchRange,
} from '@/lib/chart/spec';
import { periodStats, type PeriodStats } from '@/lib/chart/stats';
import { resample, type Interval } from '@/lib/chart/series';
import type { WatchData } from '@/lib/chart/store';
import { WATCH_MODES, WATCH_RANGE_KEYS, type LayerSetting, type WatchLayout, type WatchMode, type WatchRangeKey } from '@/lib/chart/watch-layout';
import { shortcutFor } from '@/lib/chart/shortcuts';
import { queryOf } from '@/lib/chart/watch-url';
import { useWatchLayout } from '@/hooks/useWatchLayout';
import { useFullscreen } from '@/hooks/useFullscreen';
import { useNarrow } from '@/hooks/useNarrow';
import { cn } from '@/lib/utils';
import { getFundamentalSeries, getWatchData } from '@/lib/background/client';

export const WATCH_HEIGHT = 420;

const PriceChart = dynamic(() => import('@/components/chart/PriceChart'), {
    ssr: false,
    loading: () => <div style={{ height: WATCH_HEIGHT }} className="animate-pulse rounded-lg bg-hover/60" aria-busy="true" />,
});
const IntradayChart = dynamic(() => import('@/components/chart/IntradayChart'), {
    ssr: false,
    loading: () => <div style={{ height: WATCH_HEIGHT }} className="animate-pulse rounded-lg bg-hover/60" aria-busy="true" />,
});

const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;
export const MODE_ICONS: Record<WatchMode, LucideIcon> = { single: Square, compare: GitCompareArrows, grid: LayoutGrid, gallery: Columns3 };

function Group<T extends string>({ label, items, value, onChange, text, disabled }: { label: string; items: readonly T[]; value: T | null; onChange: (v: T) => void; text: (v: T) => string; disabled?: boolean | ((v: T) => boolean) }) {
    return (
        <div className="flex flex-wrap gap-0.5" role="group" aria-label={label}>
            {items.map((v) => (
                <button key={v} type="button" onClick={() => onChange(v)} aria-pressed={value === v} disabled={typeof disabled === 'function' ? disabled(v) : disabled}
                    className={cn('btn h-7 px-2', value === v ? 'btn-primary' : 'btn-ghost')}>{text(v)}</button>
            ))}
        </div>
    );
}

/** R68: the mode icon and its popover (single / compare / grid / gallery), one line of purpose each. */
export function ModeMenu({ mode, modes, onChange }: { mode: WatchMode; modes: readonly WatchMode[]; onChange: (m: WatchMode) => void }) {
    const t = useTranslations('Watch');
    const [open, setOpen] = useState(false);
    const Icon = MODE_ICONS[mode];
    return (
        <SheetPopover open={open} onOpenChange={setOpen} title={t('modeLabel')} align="start" className="w-80 p-1.5" data={{ 'mode-menu': true }}
            trigger={(
                <button type="button" className="btn btn-ghost h-8 gap-1.5 border border-line px-2.5" aria-label={t('modeButton', { mode: t(`modes.${mode}.name`) })} data-mode-button={mode}>
                    <Icon className="size-4" aria-hidden />
                    <span className="text-[13px] font-semibold">{t(`modes.${mode}.name`)}</span>
                    <ChevronDown className="size-3.5 text-faint" aria-hidden />
                </button>
            )}>
                <ul role="menu" aria-label={t('modeLabel')} className="flex flex-col gap-0.5">
                    {modes.map((m) => {
                        const MIcon = MODE_ICONS[m];
                        return (
                            <li key={m}>
                                <button type="button" role="menuitemradio" aria-checked={m === mode} data-mode={m}
                                    onClick={() => { onChange(m); setOpen(false); }}
                                    className={cn('flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-hover', m === mode && 'bg-hover')}>
                                    <MIcon className="mt-0.5 size-4 flex-none" aria-hidden />
                                    <span className="min-w-0">
                                        <span className="block text-[13px] font-semibold">{t(`modes.${m}.name`)} <span className="ms-1 text-[11px] font-normal text-faint">{WATCH_MODES.indexOf(m) + 1}</span></span>
                                        <span className="block text-[12px] text-muted-foreground">{t(`modes.${m}.desc`)}</span>
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                </ul>
                <p className="px-2.5 pb-1 pt-1.5 text-[11.5px] text-faint">{t('modeFoot')}</p>
        </SheetPopover>
    );
}

export type WatchWorkspaceProps = {
    /** /market or a stock page's watch view (the symbol fixed to the stock). */
    context: 'market' | 'stock';
    data: WatchData;
    /** /market: the compared symbols after the first. */
    peers?: WatchData[];
    /** /market: the single chart's symbol when it isn't the first compared one (user_prefs.watchLayout.symbol). */
    singleData?: WatchData | null;
    layout: WatchLayout;
    /** Persist changes to user_prefs.watchLayout (R80: false when the URL carries its own view). */
    persist?: boolean;
    /** R80: the grid page a link asked for (from 0). */
    gridPage?: number;
    /** The ETF holdings tab on a fund's stock page. */
    holdings?: ReactNode;
    /** R77: a company's 13F holders and peers tab on a stock's page (not a fund). */
    ownership?: ReactNode;
    /** Tests: the save function. */
    save?: (l: WatchLayout) => Promise<unknown>;
    /** R69: reference symbols' data for beta and RS, read on the server for the remembered layers. */
    refs?: WatchData[];
    /** R70: the single chart's symbol's drawings, read on the server. */
    drawings?: Drawing[];
    /** R79: the user's chart templates, read on the server. */
    templates?: WatchTemplate[];
    /** R76: the single chart's stock's stored fundamentals (read from MongoDB with the page when a fundamentals layer is
     *  ticked); `due`: over a week old, so the browser asks for a fresh copy. */
    fundamentals?: StoredFundamentals | null;
};

type Refs = Record<string, WatchData | null | undefined>;
type Funds = Record<string, FundamentalsResult | undefined>;

// R68: the watch page as one chart panel: a mode icon (single / compare / grid / gallery) at the top left, range,
// interval, line type and full screen at the top right, the chart under it. The same component on /market and on a
// stock page's watch view. Only the watch page: the decision chart (DecisionChart) gets none of this (B260). Still no
// limit, order card, order link, alert or notification here (R30, B294).
export default function WatchWorkspace({ context, data, peers = [], singleData, layout: initial, persist = true, holdings, ownership, save, refs: refsInit = [], drawings: drawingsInit, templates: templatesInit = [], fundamentals: fundInit, gridPage }: WatchWorkspaceProps) {
    const t = useTranslations('Chart');
    const tw = useTranslations('Watch');
    const locale = useLocale();
    const [layout, update] = useWatchLayout(initial, { persist, save });
    const layoutRef = useRef(layout);
    useEffect(() => { layoutRef.current = layout; });
    const panel = useRef<HTMLDivElement>(null);
    const fs = useFullscreen(panel);
    const [tab, setTab] = useState<'chart' | 'holdings' | 'ownership'>('chart');

    // What can be shown here: a stock page has no grid unless the symbol is a fund (its holdings, R73)
    const modes: WatchMode[] = useMemo(() => (context === 'market' ? [...WATCH_MODES] : WATCH_MODES.filter((m) => m !== 'grid' || data.isFund)), [context, data.isFund]);
    const stored = context === 'market' ? layout.mode : layout.stockMode;
    const mode: WatchMode = modes.includes(stored) ? stored : context === 'market' ? 'compare' : 'single';
    const setMode = useCallback((m: WatchMode) => {
        if (!modes.includes(m)) return;
        update(context === 'market' ? { mode: m } : { stockMode: m });
    }, [context, update, modes]);

    // The compared symbols (the first is the stock page's own); the single chart's symbol: the stock page's own, on
    // /market the one picked there, else the first compared one
    const [compare, setCompare] = useState<WatchData[]>(() => peers.filter((p) => p.symbol !== data.symbol).slice(0, MAX_COMPARE - 1));
    const [single, setSingle] = useState<WatchData>(() => singleData ?? [data, ...peers].find((d) => d.symbol === initial.symbol) ?? data);
    // R70: the single chart's drawings and the tool picked
    const drawings = useDrawings(single.symbol, drawingsInit);
    const [tool, setTool] = useState<DrawTool>('select');
    // R79: chart templates (saved and deleted by a click, through /api/background)
    const [templates, setTemplates] = useState<WatchTemplate[]>(templatesInit);
    const [templateNote, setTemplateNote] = useState<'full' | 'failed' | null>(null);
    const templateProps = {
        list: templates, note: templateNote,
        onSave: (name: string) => {
            setTemplateNote(null);
            saveWatchTemplate({ name, layers: layout.layers, range: layout.range, interval: layout.interval, line: layout.line })
                .then((r) => (r.ok ? setTemplates(r.templates) : setTemplateNote(r.reason === 'full' ? 'full' : 'failed')), () => setTemplateNote('failed'));
        },
        onApply: (x: WatchTemplate) => { setTemplateNote(null); update(applyTemplate(x)); },
        onDelete: (name: string) => { setTemplates((l) => l.filter((x) => x.name !== name)); deleteWatchTemplate(name).then(setTemplates, () => setTemplateNote('failed')); },
    };
    const main = mode === 'compare' ? data : single;

    const range = layout.range === 'held' && (mode !== 'single' || !single.firstBuy) ? '1y' : layout.range;
    const interval = layout.interval;
    const line = layout.line;
    const intraday = range === '1d' && mode === 'single';
    const visible = useMemo(() => mode === 'grid' || (tab !== 'chart' && !fs.full) ? []
        : mode === 'compare' ? [data, ...compare] : [single], [mode, tab, fs.full, data, compare, single]);
    const feed = useWatchMarket(visible.map(d => d.symbol), intraday ? 'intraday' : 'history');
    const { base, live } = useWatchSeries(visible, feed);
    const shown = live[0] ?? main;
    const confirmed = base[0] ?? main;
    const livePeers = useMemo(() => live.slice(1), [live]);
    const closeOnly = shown !== confirmed && !feed.current[shown.symbol]?.ohl;
    const span: WatchRange = range === '1d' ? '1m' : range;
    const setRange = (r: WatchRangeKey) => update(r === '1d' ? { range: r } : { range: r, interval: defaultInterval(r) });

    // R73: a click on a grid cell opens that symbol's single chart (/market) or its stock page's watch view (a fund's
    // holdings on a stock page)
    const router = useRouter();
    const [opening, setOpening] = useState<string | null>(null);
    const openFromGrid = useCallback((symbol: string) => {
        if (context === 'stock') { router.push(`/stocks/${encodeURIComponent(symbol)}?view=watch`); return; }
        setOpening(symbol);
        getWatchData(symbol).then((d) => {
            if (!d) return;
            setSingle(d);
            drawings.load(d.symbol);
            update({ mode: 'single', symbol: d.symbol });
        }, () => {}).finally(() => setOpening(null));
    }, [context, router, drawings, update]);

    // R80: /market's address follows the view (history.replaceState: no history entries pile up, no server round trip)
    const [gridAt, setGridAt] = useState(gridPage ?? 0);
    const viewSymbols = mode === 'compare' ? [data, ...compare].map((d) => d.symbol) : [single.symbol];
    const viewQuery = context === 'market' ? queryOf({ ...layout, mode, range }, { symbols: viewSymbols, page: gridAt }) : null;
    useEffect(() => {
        if (viewQuery === null || window.location.search === `?${viewQuery}`) return;
        window.history.replaceState(window.history.state, '', `${window.location.pathname}?${viewQuery}`);
    }, [viewQuery]);

    // Keyboard: 1–4 modes, F full screen, ? the list (lib/chart/shortcuts.ts); never while typing in a field
    const [sheet, setSheet] = useState(false);
    const [moreTools, setMoreTools] = useState(false);
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            // Radix dismisses only its top layer during capture. Do not also leave
            // the workspace or process a held Esc while the layer is closing.
            if (e.defaultPrevented || e.isComposing || (e.key === 'Escape' && e.repeat) ||
                document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
            const a = shortcutFor(e);
            if (!a) return;
            if (a.startsWith('mode:')) { const m = a.slice(5) as WatchMode; if (modes.includes(m)) { e.preventDefault(); setMode(m); } }
            else if (a === 'fullscreen') { e.preventDefault(); void fs.toggle(); }
            else if (a === 'help') { e.preventDefault(); setSheet((o) => !o); }
            else if (a === 'measure' && mode === 'single') { e.preventDefault(); setTool((x) => (x === 'measure' ? 'select' : 'measure')); }
            else if (a === 'dataWindow' && mode === 'single') { e.preventDefault(); update({ dataWindow: !layoutRef.current.dataWindow }); }
            // Browsers leave real full screen on Esc themselves; this covers the overlay and a browser that passes the key on
            else if (a === 'escape' && fs.full) void fs.exit();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [modes, setMode, fs, mode, update]);

    // Full screen: the chart takes the viewport's height less the toolbar
    const [height, setHeight] = useState(WATCH_HEIGHT);
    const bodyRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!fs.full) { setHeight(WATCH_HEIGHT); return; }
        const measure = () => {
            const top = bodyRef.current?.getBoundingClientRect().top ?? 80;
            setHeight(Math.max(280, Math.floor(window.innerHeight - top - 56)));
        };
        measure();
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
    }, [fs.full, mode]);

    // R69: the layers. A reference symbol (beta, RS) is loaded when it is picked in the menu; the remembered ones came
    // with the page (no request from an effect)
    const [refs, setRefs] = useState<Refs>(() => Object.fromEntries(refsInit.map((r) => [r.symbol, r])));
    const asked = useRef(new Set(refsInit.map((r) => r.symbol)));
    const loadRef = useCallback((symbol: string) => {
        if (asked.current.has(symbol)) return;
        asked.current.add(symbol);
        getWatchData(symbol).then((d) => setRefs((r) => ({ ...r, [symbol]: d ?? null })), () => setRefs((r) => ({ ...r, [symbol]: null })));
    }, []);
    // R76: a stock's quarterly fundamentals (P/E, shares, revenue). Stored ones came with the page; the browser asks
    // /api/background when a fundamentals layer is ticked, another stock is picked with one ticked, or the page came
    // without a fresh copy. The server asks Alpha Vantage at most once a week per stock.
    const [funds, setFunds] = useState<Funds>(() => (fundInit ? { [fundInit.symbol]: fundInit.result } : {}));
    const fundAsked = useRef(new Set<string>());
    const loadFund = useCallback((symbol: string) => {
        if (fundAsked.current.has(symbol)) return;
        fundAsked.current.add(symbol);
        getFundamentalSeries(symbol).then(
            (r) => setFunds((f) => ({ ...f, [symbol]: r })),
            () => setFunds((f) => ({ ...f, [symbol]: f[symbol]?.ok ? f[symbol] : { ok: false, reason: 'failed' } })),
        );
    }, []);
    const wantFund = needsFundamentals(layout.layers);
    const fundSymbol = mode === 'single' && !single.isFund ? single.symbol : null;
    const fundNeeded = wantFund && fundSymbol !== null && (funds[fundSymbol] === undefined || (fundInit?.symbol === fundSymbol && fundInit.due));
    useEffect(() => {
        // over /api/background, never a server action (see lib/background/registry.ts)
        if (fundNeeded && fundSymbol) loadFund(fundSymbol);
    }, [fundNeeded, fundSymbol, loadFund]);
    const setLayers = useCallback((l: LayerSetting[]) => update({ layers: l }), [update]);
    const pays = main.isFund || main.dividends.length > 0;
    const volume = useMemo(() => hasVolume(main.points), [main.points]);
    const showLayers = (mode === 'single' && !intraday) || mode === 'compare';

    const w = Math.round(main.withholding * 100);
    const postLabel = main.keptCount > 0 ? t('trPostLedger', { n: main.keptCount, w }) : t('trPost', { w });
    const lineText = (b: Basis) => (b === 'post' ? t('basisPost') : b === 'pre' ? t('basisPre') : t('price'));

    const inPanel = mode === 'single' && layout.dataWindow;
    const quoteProps = { series: live, feed, range: span, intraday, candles: layout.candles && line === 'price' };
    const quote = <WatchQuote {...quoteProps} panel={inPanel} />;
    const Icon = fs.full ? Minimize2 : Maximize2;
    const toolbar = (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px]" data-watch-toolbar>
            <ModeMenu mode={mode} modes={modes} onChange={setMode} />
            {mode !== 'grid' && <span className="mono text-[14px] font-bold" data-watch-symbol>{mode === 'compare' ? [data, ...compare].map((d) => d.symbol).join(' · ') : main.symbol}</span>}
            <div className="ms-auto flex flex-wrap items-center gap-x-2 gap-y-1">
                {(mode === 'single' || mode === 'compare') && (
                    <>
                        <Group label={t('rangeLabel')} items={WATCH_RANGE_KEYS.filter(r => r !== 'held' || (mode === 'single' && !!single.firstBuy))} value={range} onChange={setRange} text={(r) => t(`ranges.${r}`)}
                            disabled={(r) => r === '1d' && mode !== 'single'} />
                        <Group label={t('intervalLabel')} items={INTERVALS} value={intraday ? null : interval} onChange={(i: Interval) => update({ interval: i })} text={(i) => t(`intervals.${i}`)} disabled={intraday} />
                    </>
                )}
                {showLayers && <LayersMenu layers={layout.layers} onChange={setLayers} compare={mode === 'compare'} pays={pays} volume={volume} onRef={loadRef} stock={!main.isFund} onFundamentals={() => loadFund(main.symbol)} templates={mode === 'single' ? templateProps : undefined} />}
                {mode === 'compare' && (
                    <button type="button" onClick={() => update({ ratio: !layout.ratio })} aria-pressed={layout.ratio && compare.length === 1} disabled={compare.length !== 1}
                        title={compare.length !== 1 ? tw('ratio.twoOnly') : tw('ratio.hint')} data-ratio-button
                        className={cn('btn h-7 px-2', layout.ratio && compare.length === 1 ? 'btn-primary' : 'btn-ghost')}>{tw('ratio.button')}</button>
                )}
                {mode === 'grid' && <Group label={t('lineLabel')} items={['post', 'pre', 'price'] as const} value={line} onChange={(b) => update({ line: b })} text={lineText} />}
                {inPanel && <span className={cn("items-center", moreTools ? "flex" : "hidden sm:flex")}><QuoteControls feed={feed} /></span>}
                {mode === 'single' && (
                    <button type="button" onClick={() => update({ dataWindow: !layout.dataWindow })} aria-pressed={layout.dataWindow} data-data-window-button
                        className={cn('btn h-7 gap-1 border border-line px-2', layout.dataWindow ? 'btn-primary' : 'btn-ghost')} title={`${tw('dataWindow.button')} (D)`}>
                        <PanelRight className="size-3.5" aria-hidden /><span className="sr-only sm:not-sr-only">{tw('dataWindow.button')}</span>
                    </button>
                )}
                {((mode === 'single' && !intraday) || mode === 'gallery') && (
                    <>
                        <Group label={t('lineLabel')} items={['post', 'pre', 'price'] as const} value={line} onChange={(b) => update({ line: b })} text={lineText} />
                        <button type="button" onClick={() => update({ candles: !layout.candles })} aria-pressed={layout.candles && line === 'price'} disabled={line !== 'price'}
                            title={line !== 'price' ? t('candlesHint') : undefined}
                            className={cn('btn h-7 px-2', layout.candles && line === 'price' ? 'btn-primary' : 'btn-ghost')}>{t('candles')}</button>
                    </>
                )}
                <button type="button" onClick={() => void fs.toggle()} aria-pressed={fs.full} className="btn btn-ghost h-7 gap-1 border border-line px-2" data-fullscreen-button
                    aria-label={fs.full ? tw('exitFullscreen') : tw('fullscreen')} title={fs.full ? tw('exitFullscreen') : tw('fullscreen')}>
                    <Icon className="size-3.5" aria-hidden />
                    {fs.full && <span>{tw('exitFullscreen')}</span>}
                </button>
                <button type="button" className="btn btn-ghost h-7 sm:hidden" aria-expanded={moreTools} onClick={() => setMoreTools(v => !v)}>{tw('moreTools')}</button>
                <span className={cn(moreTools ? 'inline-flex' : 'hidden sm:inline-flex')}><ShortcutSheet open={sheet} onOpenChange={setSheet} /></span>
            </div>
        </div>
    );

    let body: ReactNode;
    if (mode === 'compare') body = <CompareView main={shown} compare={compare} livePeers={livePeers} setCompare={setCompare} range={span} interval={interval} height={height} full={fs.full} locale={locale} onSymbols={(s) => update({ compare: s })} layers={layout.layers} ratio={layout.ratio} />;
    else if (mode === 'grid') body = (
        <>
            {opening && <p className="text-[12px] text-faint" aria-live="polite">{tw('grid.opening', { symbol: opening })}</p>}
            <GridView settings={layout.grid} onSettings={(p) => update((l) => ({ grid: { ...l.grid, ...p } }))} line={line} height={height} full={fs.full} onOpen={openFromGrid} initialPage={gridPage} onPage={setGridAt}
                fixedSource={context === 'stock' ? `etf:${data.symbol}` : undefined} />
        </>
    );
    else if (mode === 'gallery') body = (
        <GalleryView data={shown} confirmed={confirmed} line={line} candles={layout.candles && !closeOnly} locale={locale} postLabel={postLabel} canChange={context === 'market'}
            onSymbol={(d) => { setSingle(d); update({ symbol: d.symbol }); drawings.load(d.symbol); }} layers={layout.layers} refs={refs} drawings={drawings}
            markers={layout.markers} onOpen={(r, i) => update({ ...(context === 'market' ? { mode: 'single' as const } : { stockMode: 'single' as const }), range: r, interval: i })} />
    );
    else body = (
        <SingleView data={shown} feed={feed} range={span} intraday={intraday} interval={interval} line={line} candles={layout.candles && !closeOnly} height={height} full={fs.full} locale={locale} postLabel={postLabel}
            canChange={context === 'market'} onSymbol={(d) => { setSingle(d); update({ symbol: d.symbol }); drawings.load(d.symbol); }} layers={layout.layers} refs={refs} fundamentals={funds[main.symbol]}
            drawings={drawings} tool={tool} setTool={setTool} magnet={layout.magnet} setMagnet={(m) => update({ magnet: m })}
            markers={layout.markers} setMarkers={(m) => update({ markers: m })} dataWindow={inPanel ? { quote, onClose: () => update({ dataWindow: false }) } : undefined} />
    );

    return (
        // In the browser's real full screen only the panel is drawn: its popovers and sheets portal into it (review of batch 11)
        <PortalContainer.Provider value={fs.full && !fs.overlay ? panel.current : null}>
        <div ref={panel} data-chart="watch" data-watch-mode={mode} data-fullscreen={fs.full || undefined}
            className={cn('flex flex-col gap-2 bg-card p-3', fs.full && 'overflow-auto', fs.overlay && 'fixed inset-0 z-50')}>
            <WatchSessionBeacon path={context === 'market' ? '/market' : `/stocks/${data.symbol}`} mode={mode} fullscreen={fs.full} />
            {(holdings || ownership) && !fs.full && (
                <div className="flex flex-wrap gap-1 text-[12px]" role="tablist">
                    {(['chart', ...(holdings ? ['holdings'] as const : []), ...(ownership ? ['ownership'] as const : [])] as const).map((k) => (
                        <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} data-tab-button={k}
                            className={cn('btn h-7 px-2', tab === k ? 'btn-primary' : 'btn-ghost')}>{k === 'chart' ? t('tabChart') : k === 'holdings' ? t('tabHoldings') : t('tabOwnership')}</button>
                    ))}
                </div>
            )}
            {tab === 'holdings' && holdings && !fs.full ? <div data-tab="holdings">{holdings}</div>
                : tab === 'ownership' && ownership && !fs.full ? <div data-tab="ownership">{ownership}</div> : (
                <>
                    {toolbar}
                    {layout.range === 'held' && range !== 'held' && mode === 'single' && <p className="text-[12px] text-warn">{tw('heldUnavailable')}</p>}
                    {inPanel ? <div className="@container"><WatchQuote {...quoteProps} compact /></div> : quote}
                    <div ref={bodyRef} className="flex flex-col gap-2">{body}</div>
                    {mode !== 'grid' && !intraday && (
                        <ChartCaption kind={mode === 'compare' ? (layout.ratio && compare.length === 1 ? 'ratio' : 'compare') : 'line'} line={line} w={w}
                            kept={mode === 'compare' ? 0 : main.keptCount} lastDate={confirmed.lastDate} stale={confirmed.stale} />
                    )}
                </>
            )}
        </div>
        </PortalContainer.Provider>
    );
}

function SymbolInput({ onPick, label, placeholder }: { onPick: (d: WatchData) => void; label: string; placeholder: string }) {
    const t = useTranslations('Chart');
    const [input, setInput] = useState('');
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const submit = async (e: FormEvent) => {
        e.preventDefault();
        const s = input.trim().toUpperCase();
        setNote(null);
        if (!SYMBOL.test(s)) return setInput('');
        setBusy(true);
        try {
            const got = await getWatchData(s);
            if (got) onPick(got);
            else setNote(t('compare.failed', { symbol: s }));
        } catch {
            setNote(t('compare.failed', { symbol: s }));
        } finally {
            setBusy(false);
            setInput('');
        }
    };
    return (
        <form onSubmit={submit} className="flex items-center gap-1">
            <input value={input} onChange={(e) => setInput(e.target.value)} maxLength={10} aria-label={label}
                placeholder={placeholder} className="h-7 w-28 rounded-md border border-input bg-transparent px-2 uppercase" />
            <button type="submit" className="btn btn-ghost h-7 px-2" disabled={busy}>{label}</button>
            {note && <span className="text-[12px] text-warn">{note}</span>}
        </form>
    );
}

type SingleProps = {
    data: WatchData; feed: WatchFeed; range: WatchRange; intraday: boolean; interval: Interval; line: Basis; candles: boolean; height: number; full: boolean; locale: string; postLabel: string;
    canChange: boolean; onSymbol: (d: WatchData) => void; layers: LayerSetting[]; refs: Refs; fundamentals?: FundamentalsResult;
    drawings: DrawingsApi; tool: DrawTool; setTool: (t: DrawTool) => void; magnet: boolean; setMagnet: (m: boolean) => void;
    markers: Record<string, boolean>; setMarkers: (m: Record<string, boolean>) => void; dataWindow?: DataWindowControls;
};

/** Pane labels: the layer's name, parameters and (i). */
function useChartLayers(outs: LayerOut[], settings: LayerSetting[]): ChartLayer[] {
    const name = useLayerName();
    return useMemo(() => {
        const byUid = new Map(settings.map((s) => [s.uid, s]));
        return outs.filter((o) => byUid.has(o.uid)).map((out) => {
            const s = byUid.get(out.uid)!;
            return { out, label: <><span>{name(s)}</span><LayerInfo setting={s} /></> };
        });
    }, [outs, settings, name]);
}

/** R69: every layer worked out in the browser from the bars already on the page (B262), cut to the dates shown. */
function layerOuts(spec: ReturnType<typeof watchSpec>, data: WatchData, line: Basis, interval: Interval, layers: LayerSetting[], refs: Refs, fundamentals?: FundamentalsResult): LayerOut[] {
    const shown = spec.candles ? spec.candles.map((c) => c.time) : spec.lines[0]?.data.map((p) => p.time) ?? [];
    const firstShown = spec.candles ? null : spec.lines[0]?.data[0];
    const at = firstShown ? data.points.find((p) => p.date === firstShown.time) : null;
    const scale = at && firstShown ? firstShown.value / valuesOf([at], line)[0] : 1;
    const refPoints = Object.fromEntries(Object.entries(refs).map(([k, v]) => [k, v ? v.points : v]));
    return watchLayers(layers, {
        points: data.points, basis: line, withholding: data.withholding, dividends: data.dividends, splits: data.splits, isFund: data.isFund,
        refs: refPoints, shown, interval, scale: Number.isFinite(scale) && scale > 0 ? scale : 1, priceShown: line === 'price', fundamentals,
    }).map((o) => (o.empty === 'loading' && refs[paramsOf(layers.find((l) => l.uid === o.uid)!).ref!] === null ? { ...o, empty: 'loadFailed' as const } : o));
}

/** The watch chart's marker and line names. */
function useWatchLabels(postLabel: string): WatchLabels {
    const t = useTranslations('Chart');
    return useMemo(() => ({
        trPost: postLabel, trPre: t('trPre'), price: t('price'), dividend: t('dividend'),
        split: (r: number) => t('split', { ratio: r }), event: (type: string) => t(`events.${type as 'lockup_expiry'}`), earnings: t('earnings'),
        high52: t('high52'), low52: t('low52'),
    }), [postLabel, t]);
}

/** In full screen the panes come out of the main chart's height. */
const mainHeight = (height: number, full: boolean, outs: LayerOut[]) =>
    full ? Math.max(200, height - outs.filter(drawsPane).length * PANE_HEIGHT) : height;

/** R68: one symbol over a long span (R29's watch chart), with the period table. */
function SingleView({ data, feed, range, intraday, interval, line, candles, height, full, locale, postLabel, canChange, onSymbol, layers, refs, fundamentals, drawings, tool, setTool, magnet, setMagnet, markers, setMarkers, dataWindow }: SingleProps) {
    const td = useTranslations('Watch.draw');
    const t = useTranslations('Chart');
    // R80: under 900 px the drawing tools hide behind a "Draw" button
    const narrow = useNarrow();
    const [drawOpen, setDrawOpen] = useState(false);
    const sessionDates = useMemo(() => data.points.map((p) => p.date), [data.points]);
    const tw = useTranslations('Watch');
    const labels = useWatchLabels(postLabel);
    const spec = useMemo(() => watchSpec(data, { range, interval, line, candles, labels, markers }), [data, range, interval, line, candles, labels, markers]);
    const stats = useMemo(() => compareWindows([data], range, data.firstBuy)
        .map(({ symbol, window }) => periodStats(symbol, window, data.dividends, data.withholding, data.splits))
        .filter((s): s is PeriodStats => s !== null), [data, range]);
    // R69: every layer worked out here in the browser from the bars already on the page (B262)
    const outs = useMemo(() => {
        if (intraday || !layers.length) return [];
        return layerOuts(spec, data, line, interval, layers, refs, fundamentals);
    }, [intraday, layers, spec, data, line, interval, refs, fundamentals]);
    const chartLayers = useChartLayers(outs, layers);
    // R70: the drawings made on this line (candles are the price); the others are counted in a note (B269)
    const basis: Basis = candles && line === 'price' ? 'price' : line;
    // R79: "your notes" off hides the text notes (the other drawings stay)
    const notesOn = markerShown(markers, 'note');
    const on = useMemo(() => drawingsOn(notesOn ? drawings.items : drawings.items.filter((d) => d.kind !== 'text'), basis), [drawings.items, basis, notesOn]);
    const hiddenNote = (Object.entries(on.hidden) as [Basis, number][])
        .map(([b, n]) => td('hidden', { n, basis: td(`basisNames.${b}`) })).join(' · ');
    const draw: DrawProps = {
        items: on.shown, tool, magnet, symbol: data.symbol, basis,
        onCreate: drawings.create, onUpdate: drawings.update, onDelete: drawings.remove, onToolDone: () => setTool('select'), textLabel: td('notePlaceholder'),
        sessions: sessionDates,
    };
    // R79: the data window: the crosshair's day (the last one until the pointer is on the chart)
    const [hover, setHover] = useState<string | null>(null);
    const withWindow = !!dataWindow && !intraday;
    const periods = useMemo(() => (withWindow ? new Map(resample(data.points, interval).map((p) => [p.date, p])) : null), [withWindow, data.points, interval]);
    const lineAt = useMemo(() => new Map((spec.lines.find((l) => l.main)?.data ?? []).map((p) => [p.time, p.value])), [spec]);
    useEffect(() => { setHover(null); }, [withWindow, data.symbol, interval, range, line, candles]);
    const dwTime = hover && periods?.has(hover) ? hover : spec.candles?.at(-1)?.time ?? spec.lines[0]?.data.at(-1)?.time ?? null;
    const dwBar = dwTime ? periods?.get(dwTime) : undefined;
    const partial = dwBar?.provisional === 'price';
    const dwPoint: DataWindowPoint | null = dwBar ? {
        open: partial ? null : dwBar.open, high: partial ? null : dwBar.high, low: partial ? null : dwBar.low,
        close: dwBar.price, provisional: !!dwBar.provisional, line: lineAt.get(dwTime!) ?? null, volume: dwBar.provisional ? null : (dwBar as IndPoint).volume ?? null,
    } : null;
    const empty = <div style={{ height }} className="grid place-items-center text-[13px] text-faint">{t('loadFailed')}</div>;
    return (
        <>
            {canChange && <div className="flex justify-end text-[12px]"><SymbolInput onPick={onSymbol} label={tw('changeSymbol')} placeholder={t('compare.placeholder')} /></div>}
            {intraday ? <IntradayChart symbol={data.symbol} points={data.points} feed={feed} dataWindow={dataWindow} /> : (
                <>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {narrow && (
                            <button type="button" onClick={() => setDrawOpen((o) => !o)} aria-expanded={drawOpen} data-draw-toggle
                                className={cn('btn h-6 gap-1 px-1.5 text-[11.5px]', drawOpen || tool !== 'select' ? 'btn-primary' : 'btn-ghost')}>
                                <PenLine className="size-3" aria-hidden />{td('button')}
                            </button>
                        )}
                        <MarkerMenu markers={markers} onChange={setMarkers} />
                        <LayerLegend outs={outs} settings={layers} />
                    </div>
                    {narrow && drawOpen && <DrawToolbar horizontal tool={tool} onTool={setTool} magnet={magnet} onMagnet={setMagnet} symbol={data.symbol} count={drawings.items.length} onClear={drawings.clear} />}
                    <ChartRow panel={dataWindow && <DataWindow controls={dataWindow} time={dwTime} point={dwPoint} period={interval}
                        outs={outs} settings={layers} lineLabel={line === 'post' ? postLabel : line === 'pre' ? t('trPre') : t('price')} />}>
                        {!narrow && <DrawToolbar tool={tool} onTool={setTool} magnet={magnet} onMagnet={setMagnet} symbol={data.symbol} count={drawings.items.length} onClear={drawings.clear} />}
                        <div className="min-w-0 flex-1">
                            <ChartBoundary fallback={empty}>
                                <PriceChart spec={spec} height={mainHeight(height, full, outs)} locale={locale} layers={chartLayers.length ? chartLayers : undefined} draw={draw}
                                    onHover={dataWindow ? setHover : undefined} />
                            </ChartBoundary>
                        </div>
                    </ChartRow>
                    {(hiddenNote || drawings.note) && (
                        <p className={cn('text-[12px]', drawings.note ? 'text-warn' : 'text-muted-foreground')} data-draw-note>
                            {drawings.note === 'full' ? td('full', { symbol: data.symbol }) : drawings.note === 'failed' ? td('failed') : hiddenNote}
                        </p>
                    )}
                    <StatsTable rows={stats} w={Math.round(data.withholding * 100)} />
                </>
            )}
        </>
    );
}

type CompareProps = {
    main: WatchData; compare: WatchData[]; livePeers: WatchData[]; setCompare: (f: (c: WatchData[]) => WatchData[]) => void; range: WatchRange; interval: Interval; height: number; full: boolean; locale: string;
    onSymbols: (symbols: string[]) => void; layers: LayerSetting[]; ratio: boolean;
};

/** R30/R68: up to four symbols as after-tax total return from 0% on the same day, with the period table. */
function CompareView({ main, compare, livePeers, setCompare, range, interval, height, full, locale, onSymbols, layers, ratio }: CompareProps) {
    const t = useTranslations('Chart');
    const [note, setNote] = useState<string | null>(null);
    const all = useMemo(() => [main, ...livePeers], [main, livePeers]);
    const spec = useMemo(() => compareSpec(all, { range, interval }), [all, range, interval]);
    // R74: A ÷ B when exactly two are compared and the switch is on
    const ratioLabel = all.length === 2 ? `${all[0].symbol} ÷ ${all[1].symbol}` : '';
    const ratioChart = useMemo(() => (ratio && all.length === 2 ? ratioSpec(all, { range, interval, label: ratioLabel }) : null), [ratio, all, range, interval, ratioLabel]);
    const stats = useMemo(() => compareWindows(all, range)
        .map(({ symbol, window }) => {
            const d = all.find((x) => x.symbol === symbol)!;
            return periodStats(symbol, window, d.dividends, d.withholding, d.splits);
        })
        .filter((s): s is PeriodStats => s !== null), [all, range]);
    // R69 (B265): drawdown and rolling statistics only, one line per symbol in the compare colours
    const outs = useMemo(() => (layers.length ? compareLayers(layers, spec.lines.map((l) => ({
        symbol: l.id, points: all.find((d) => d.symbol === l.id)?.points ?? [], shown: l.data.map((p) => p.time),
    })), interval) : []), [layers, spec, all, interval]);
    const chartLayers = useChartLayers(outs, layers);
    const w = Math.round(main.withholding * 100);
    const change = (next: WatchData[]) => { setCompare(() => next); onSymbols([main.symbol, ...next.map((d) => d.symbol)]); };
    const add = (d: WatchData) => {
        setNote(null);
        if (d.symbol === main.symbol || compare.some((c) => c.symbol === d.symbol)) return;
        if (compare.length >= MAX_COMPARE - 1) return setNote(t('compare.max', { n: MAX_COMPARE }));
        change([...compare, d].slice(0, MAX_COMPARE - 1));
    };
    const empty = <div style={{ height }} className="grid place-items-center text-[13px] text-faint">{t('loadFailed')}</div>;
    return (
        <>
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                <ul className="flex flex-wrap items-center gap-1.5" data-compare>
                    <li className="mono pill h-6 px-2">{main.symbol}</li>
                    {compare.map((c) => (
                        <li key={c.symbol} className="mono pill h-6 gap-1 px-2">
                            {c.symbol}
                            <button type="button" aria-label={t('compare.remove', { symbol: c.symbol })} onClick={() => change(compare.filter((y) => y.symbol !== c.symbol))}><X className="size-3" /></button>
                        </li>
                    ))}
                </ul>
                <span className="ms-auto"><SymbolInput onPick={add} label={t('compare.add')} placeholder={t('compare.placeholder')} /></span>
            </div>
            {note && <p className="text-[12px] text-warn">{note}</p>}
            {ratioChart && <p className="text-[12px] font-semibold" data-ratio-title>{ratioLabel}</p>}
            <LayerLegend outs={outs} settings={layers} />
            <ChartBoundary fallback={empty}>
                <PriceChart spec={ratioChart ?? spec} height={mainHeight(height, full, outs)} locale={locale} layers={chartLayers.length ? chartLayers : undefined} />
            </ChartBoundary>
            <StatsTable rows={stats} w={w} />
        </>
    );
}

/** R75: the three panes of the gallery: one year daily, five years weekly, all of it monthly (one set of daily bars). */
export const GALLERY_PANES: { key: 'd1y' | 'w5y' | 'mAll'; range: WatchRange; interval: Interval }[] = [
    { key: 'd1y', range: '1y', interval: 'day' },
    { key: 'w5y', range: '5y', interval: 'week' },
    { key: 'mAll', range: 'all', interval: 'month' },
];
const GALLERY_HEIGHT = 260;

type GalleryProps = {
    data: WatchData; line: Basis; candles: boolean; locale: string; postLabel: string; canChange: boolean; onSymbol: (d: WatchData) => void;
    layers: LayerSetting[]; refs: Refs; drawings: DrawingsApi; markers: Record<string, boolean>; onOpen: (range: WatchRange, interval: Interval) => void;
};

/**
 * R75: the same symbol side by side at three scales, and its monthly seasonality under them. Line type, main-chart
 * overlays and drawings are the single chart's, in all three (B270). A pane's title opens it in the single chart at
 * its range and interval.
 */
function GalleryView({ data, confirmed, line, candles, locale, postLabel, canChange, onSymbol, layers, refs, drawings, markers, onOpen }: GalleryProps & { confirmed: WatchData }) {
    const t = useTranslations('Chart');
    const tw = useTranslations('Watch');
    const overlays = useMemo(() => layers.filter((l) => LAYER_BY_KIND.get(l.kind)?.group === 'overlay'), [layers]);
    const lineLabel = line === 'post' ? t('basisPost') : line === 'pre' ? t('basisPre') : t('price');
    return (
        <>
            {canChange && <div className="flex justify-end text-[12px]"><SymbolInput onPick={onSymbol} label={tw('changeSymbol')} placeholder={t('compare.placeholder')} /></div>}
            <div className="grid gap-2 lg:grid-cols-3" data-gallery>
                {GALLERY_PANES.map((p) => (
                    <GalleryPane key={p.key} pane={p} data={data} line={line} candles={candles} locale={locale} postLabel={postLabel}
                        layers={overlays} refs={refs} drawings={drawings} markers={markers} onOpen={onOpen} />
                ))}
            </div>
            <SeasonalityCard symbol={data.symbol} points={confirmed.points} basis={line} lineLabel={lineLabel} />
        </>
    );
}

function GalleryPane({ pane, data, line, candles, locale, postLabel, layers, refs, drawings, markers, onOpen }: Omit<GalleryProps, 'canChange' | 'onSymbol'> & { pane: (typeof GALLERY_PANES)[number] }) {
    const t = useTranslations('Chart');
    const tw = useTranslations('Watch.gallery');
    const td = useTranslations('Watch.draw');
    const labels = useWatchLabels(postLabel);
    const spec = useMemo(() => watchSpec(data, { range: pane.range, interval: pane.interval, line, candles, labels, markers }), [data, pane, line, candles, labels, markers]);
    const outs = useMemo(() => (layers.length ? layerOuts(spec, data, line, pane.interval, layers, refs) : []), [spec, data, line, pane.interval, layers, refs]);
    const chartLayers = useChartLayers(outs, layers);
    const basis: Basis = candles && line === 'price' ? 'price' : line;
    const notesOn = markerShown(markers, 'note');
    const sessions = useMemo(() => data.points.map((p) => p.date), [data.points]);
    const on = useMemo(() => drawingsOn(notesOn ? drawings.items : drawings.items.filter((d) => d.kind !== 'text'), basis), [drawings.items, basis, notesOn]);
    // Drawings show and can be moved here; new ones are drawn in the single chart
    const draw: DrawProps = {
        items: on.shown, tool: 'select', magnet: false, symbol: data.symbol, basis,
        onCreate: drawings.create, onUpdate: drawings.update, onDelete: drawings.remove, onToolDone: () => {}, textLabel: td('notePlaceholder'), sessions,
    };
    const title = tw(pane.key);
    return (
        <div className="min-w-0 rounded-lg border border-line p-2" data-gallery-pane={pane.key}>
            <button type="button" onClick={() => onOpen(pane.range, pane.interval)} className="mb-1 text-[13px] font-semibold hover:underline"
                title={tw('open')} aria-label={`${title} · ${tw('open')}`} data-gallery-open={pane.key}>{title}</button>
            <ChartBoundary fallback={<div style={{ height: GALLERY_HEIGHT }} className="grid place-items-center text-[13px] text-faint">{t('loadFailed')}</div>}>
                <PriceChart spec={spec} height={GALLERY_HEIGHT} locale={locale} layers={chartLayers.length ? chartLayers : undefined} draw={draw} />
            </ChartBoundary>
        </div>
    );
}
