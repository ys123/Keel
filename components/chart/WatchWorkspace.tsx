'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useLocale, useTranslations } from 'next-intl';
import { ChevronDown, Columns3, GitCompareArrows, LayoutGrid, Maximize2, Minimize2, Square, X, type LucideIcon } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import ChartBoundary from '@/components/chart/ChartBoundary';
import StatsTable from '@/components/chart/StatsTable';
import WatchSessionBeacon from '@/components/chart/WatchSessionBeacon';
import {
    INTERVALS, MAX_COMPARE, compareSpec, compareWindows, defaultInterval, watchSpec, type Basis, type WatchRange,
} from '@/lib/chart/spec';
import { periodStats, type PeriodStats } from '@/lib/chart/stats';
import type { Interval } from '@/lib/chart/series';
import type { WatchData } from '@/lib/chart/store';
import { WATCH_MODES, WATCH_RANGE_KEYS, type WatchLayout, type WatchMode, type WatchRangeKey } from '@/lib/chart/watch-layout';
import { shortcutFor } from '@/lib/chart/shortcuts';
import { useWatchLayout } from '@/hooks/useWatchLayout';
import { useFullscreen } from '@/hooks/useFullscreen';
import { cn } from '@/lib/utils';
import { getWatchData } from '@/lib/background/client';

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
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button type="button" className="btn btn-ghost h-8 gap-1.5 border border-line px-2.5" aria-label={t('modeButton', { mode: t(`modes.${mode}.name`) })} data-mode-button={mode}>
                    <Icon className="size-4" aria-hidden />
                    <span className="text-[13px] font-semibold">{t(`modes.${mode}.name`)}</span>
                    <ChevronDown className="size-3.5 text-faint" aria-hidden />
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-80 p-1.5" data-mode-menu>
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
            </PopoverContent>
        </Popover>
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
    /** The ETF holdings tab on a fund's stock page. */
    holdings?: ReactNode;
    /** Tests: the save function. */
    save?: (l: WatchLayout) => Promise<unknown>;
};

// R68: the watch page as one chart panel: a mode icon (single / compare / grid / gallery) at the top left, range,
// interval, line type and full screen at the top right, the chart under it. The same component on /market and on a
// stock page's watch view. Only the watch page: the decision chart (DecisionChart) gets none of this (B260). Still no
// limit, order card, order link, alert or notification here (R30, B294).
export default function WatchWorkspace({ context, data, peers = [], singleData, layout: initial, persist = true, holdings, save }: WatchWorkspaceProps) {
    const t = useTranslations('Chart');
    const tw = useTranslations('Watch');
    const locale = useLocale();
    const [layout, update] = useWatchLayout(initial, { persist, save });
    const panel = useRef<HTMLDivElement>(null);
    const fs = useFullscreen(panel);
    const [tab, setTab] = useState<'chart' | 'holdings'>('chart');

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
    const [single, setSingle] = useState<WatchData>(singleData ?? data);
    const main = mode === 'compare' ? data : single;

    const range = layout.range;
    const interval = layout.interval;
    const line = layout.line;
    const intraday = range === '1d' && mode === 'single';
    const span: WatchRange = range === '1d' ? '1m' : range;
    const setRange = (r: WatchRangeKey) => update(r === '1d' ? { range: r } : { range: r, interval: defaultInterval(r) });

    // Keyboard: 1–4 modes, F full screen (lib/chart/shortcuts.ts); never while typing in a field
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const a = shortcutFor(e);
            if (!a) return;
            if (a.startsWith('mode:')) { const m = a.slice(5) as WatchMode; if (modes.includes(m)) { e.preventDefault(); setMode(m); } }
            else if (a === 'fullscreen') { e.preventDefault(); void fs.toggle(); }
            // Browsers leave real full screen on Esc themselves; this covers the overlay and a browser that passes the key on
            else if (a === 'escape' && fs.full) void fs.exit();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [modes, setMode, fs]);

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

    const w = Math.round(main.withholding * 100);
    const postLabel = main.keptCount > 0 ? t('trPostLedger', { n: main.keptCount, w }) : t('trPost', { w });
    const lineText = (b: Basis) => (b === 'post' ? t('basisPost') : b === 'pre' ? t('basisPre') : t('price'));

    const Icon = fs.full ? Minimize2 : Maximize2;
    const toolbar = (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px]" data-watch-toolbar>
            <ModeMenu mode={mode} modes={modes} onChange={setMode} />
            <span className="mono text-[14px] font-bold" data-watch-symbol>{mode === 'compare' ? [data, ...compare].map((d) => d.symbol).join(' · ') : main.symbol}</span>
            <div className="ms-auto flex flex-wrap items-center gap-x-2 gap-y-1">
                {(mode === 'single' || mode === 'compare') && (
                    <>
                        <Group label={t('rangeLabel')} items={WATCH_RANGE_KEYS} value={range} onChange={setRange} text={(r) => t(`ranges.${r}`)}
                            disabled={(r) => r === '1d' && mode !== 'single'} />
                        <Group label={t('intervalLabel')} items={INTERVALS} value={intraday ? null : interval} onChange={(i: Interval) => update({ interval: i })} text={(i) => t(`intervals.${i}`)} disabled={intraday} />
                    </>
                )}
                {mode === 'single' && !intraday && (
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
            </div>
        </div>
    );

    let body: ReactNode;
    if (mode === 'compare') body = <CompareView main={data} compare={compare} setCompare={setCompare} range={span} interval={interval} height={height} locale={locale} onSymbols={(s) => update({ compare: s })} />;
    else if (mode === 'grid') body = <p className="grid place-items-center text-[13px] text-faint" style={{ height }} data-grid-pending>{tw('gridSoon')}</p>;
    else if (mode === 'gallery') body = <p className="grid place-items-center text-[13px] text-faint" style={{ height }} data-gallery-pending>{tw('gallerySoon')}</p>;
    else body = (
        <SingleView data={main} range={span} intraday={intraday} interval={interval} line={line} candles={layout.candles} height={height} locale={locale} postLabel={postLabel}
            canChange={context === 'market'} onSymbol={(d) => { setSingle(d); update({ symbol: d.symbol }); }} />
    );

    return (
        <div ref={panel} data-chart="watch" data-watch-mode={mode} data-fullscreen={fs.full || undefined}
            className={cn('flex flex-col gap-2 bg-card p-3', fs.full && 'overflow-auto', fs.overlay && 'fixed inset-0 z-50')}>
            <WatchSessionBeacon path={context === 'market' ? '/market' : `/stocks/${data.symbol}`} mode={mode} fullscreen={fs.full} />
            {holdings && !fs.full && (
                <div className="flex gap-1 text-[12px]" role="tablist">
                    {(['chart', 'holdings'] as const).map((k) => (
                        <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                            className={cn('btn h-7 px-2', tab === k ? 'btn-primary' : 'btn-ghost')}>{k === 'chart' ? t('tabChart') : t('tabHoldings')}</button>
                    ))}
                </div>
            )}
            {tab === 'holdings' && holdings && !fs.full ? <div data-tab="holdings">{holdings}</div> : (
                <>
                    {toolbar}
                    <div ref={bodyRef} className="flex flex-col gap-2">{body}</div>
                    <p className="text-end text-[12px] text-faint" data-source>{main.stale ? t('sourceStale', { date: main.lastDate }) : t('source', { date: main.lastDate })}</p>
                </>
            )}
        </div>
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
    data: WatchData; range: WatchRange; intraday: boolean; interval: Interval; line: Basis; candles: boolean; height: number; locale: string; postLabel: string;
    canChange: boolean; onSymbol: (d: WatchData) => void;
};

/** R68: one symbol over a long span (R29's watch chart), with the period table. */
function SingleView({ data, range, intraday, interval, line, candles, height, locale, postLabel, canChange, onSymbol }: SingleProps) {
    const t = useTranslations('Chart');
    const tw = useTranslations('Watch');
    const spec = useMemo(() => watchSpec(data, {
        range, interval, line, candles,
        labels: {
            trPost: postLabel, trPre: t('trPre'), price: t('price'), dividend: t('dividend'),
            split: (r) => t('split', { ratio: r }), event: (type) => t(`events.${type as 'lockup_expiry'}`), earnings: t('earnings'),
        },
    }), [data, range, interval, line, candles, postLabel, t]);
    const stats = useMemo(() => compareWindows([data], range)
        .map(({ symbol, window }) => periodStats(symbol, window, data.dividends, data.withholding, data.splits))
        .filter((s): s is PeriodStats => s !== null), [data, range]);
    const empty = <div style={{ height }} className="grid place-items-center text-[13px] text-faint">{t('loadFailed')}</div>;
    return (
        <>
            {canChange && <div className="flex justify-end text-[12px]"><SymbolInput onPick={onSymbol} label={tw('changeSymbol')} placeholder={t('compare.placeholder')} /></div>}
            {intraday ? <IntradayChart symbol={data.symbol} points={data.points} /> : (
                <>
                    <p className="text-[12px] text-faint">{line === 'post' ? postLabel : line === 'pre' ? t('trPre') : t('price')}</p>
                    <ChartBoundary fallback={empty}>
                        <PriceChart spec={spec} height={height} locale={locale} />
                    </ChartBoundary>
                    <StatsTable rows={stats} w={Math.round(data.withholding * 100)} />
                </>
            )}
        </>
    );
}

type CompareProps = {
    main: WatchData; compare: WatchData[]; setCompare: (f: (c: WatchData[]) => WatchData[]) => void; range: WatchRange; interval: Interval; height: number; locale: string;
    onSymbols: (symbols: string[]) => void;
};

/** R30/R68: up to four symbols as after-tax total return from 0% on the same day, with the period table. */
function CompareView({ main, compare, setCompare, range, interval, height, locale, onSymbols }: CompareProps) {
    const t = useTranslations('Chart');
    const [note, setNote] = useState<string | null>(null);
    const all = useMemo(() => [main, ...compare], [main, compare]);
    const spec = useMemo(() => compareSpec(all, { range, interval }), [all, range, interval]);
    const stats = useMemo(() => compareWindows(all, range)
        .map(({ symbol, window }) => {
            const d = all.find((x) => x.symbol === symbol)!;
            return periodStats(symbol, window, d.dividends, d.withholding, d.splits);
        })
        .filter((s): s is PeriodStats => s !== null), [all, range]);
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
            <p className="text-[12px] text-faint">{t('compare.note', { w })}</p>
            <ChartBoundary fallback={empty}>
                <PriceChart spec={spec} height={height} locale={locale} />
            </ChartBoundary>
            <StatsTable rows={stats} w={w} />
        </>
    );
}
