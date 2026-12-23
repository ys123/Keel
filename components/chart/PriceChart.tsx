'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
    AreaSeries, CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, LineStyle, PriceScaleMode, createChart, createSeriesMarkers,
    type IChartApi, type ISeriesApi, type SeriesMarker, type SeriesType, type Time,
} from 'lightweight-charts';
import type { ChartSpec, LineKind, MarkerKind, PriceLineSpec } from '@/lib/chart/spec';
import { LAYER_COLORS, PANE_HEIGHT, drawsPane, type LayerLine, type LayerOut } from '@/lib/chart/layers';
import { measure } from '@/lib/chart/watch-tools';
import { TOUCH_POINT_PX, hitTest, logicalToDate, newDrawingId, pointsOf, shifted, snapPrice, type DrawPoint, type DrawTool, type Drawing, type DrawingKind, type XY } from '@/lib/chart/drawings';
import type { Basis } from '@/lib/chart/spec';
import { DrawingsPrimitive } from '@/components/chart/drawing-primitive';
import { cn } from '@/lib/utils';
import { useTranslations } from 'next-intl';
import { shortcutFor } from '@/lib/chart/shortcuts';

// R28/R30: the one chart component. It draws a ChartSpec (lib/chart/spec.ts) with lightweight-charts (Apache-2.0,
// by TradingView; no logo on the chart at the user's request: the NOTICE and a link to tradingview.com are at the
// bottom of Profile, as the library's licence allows, and in THIRD_PARTY_NOTICES). Everything
// runs in this page's own code: no script or iframe from another site. R69: the watch page may pass `layers` (lines over
// the price, panes under it, the volume profile); the decision chart passes none and is drawn exactly as before (B260).

// The app's dark theme as hex (the canvas doesn't read CSS variables)
const C = {
    bg: '#1f1e1a', text: '#a29f96', grid: 'rgba(255,255,255,0.04)', border: '#3a3832',
    trPost: '#5fd3be', trPre: '#8fb4e8', price: '#d8d4ca', compare: ['#5fd3be', '#e6b35a', '#b39cf0', '#e88a7a'],
    buy: '#5fd3be', dividend: '#8f8b80', split: '#e6b35a', event: '#e88a7a', earnings: '#b39cf0',
    avgCost: '#d8d4ca', limit: '#e6b35a', prevClose: '#8f8b80', band: 'rgba(143,180,232,0.12)', bandLine: 'rgba(143,180,232,0.45)',
    up: '#9fd7a8', down: '#e8a497',
};

const lineColor = (kind: LineKind, i: number) => (kind === 'compare' ? C.compare[i % C.compare.length] : C[kind]);
const markerStyle: Record<MarkerKind, Pick<SeriesMarker<Time>, 'color' | 'shape'> & { position: 'aboveBar' | 'belowBar' | 'atPriceMiddle' }> = {
    buy: { color: C.buy, shape: 'circle', position: 'atPriceMiddle' },
    dividend: { color: C.dividend, shape: 'arrowUp', position: 'belowBar' },
    split: { color: C.split, shape: 'square', position: 'belowBar' },
    event: { color: C.event, shape: 'square', position: 'aboveBar' },
    earnings: { color: C.earnings, shape: 'circle', position: 'aboveBar' },
    // R79 (watch page only)
    high52: { color: C.up, shape: 'arrowUp', position: 'aboveBar' },
    low52: { color: C.down, shape: 'arrowDown', position: 'belowBar' },
};
const priceLineStyle: Record<PriceLineSpec['kind'], { color: string; style: LineStyle }> = {
    avgCost: { color: C.avgCost, style: LineStyle.Dashed },
    limit: { color: C.limit, style: LineStyle.Solid },
    prevClose: { color: C.prevClose, style: LineStyle.Dotted },
};

export type PriceChartProps = {
    spec: ChartSpec;
    height: number;
    locale: string;
    /** Extra lines shown while the crosshair is on a point (e.g. the buys of that week). */
    details?: Record<string, string[]>;
    /** Intraday: times are "YYYY-MM-DDTHH:mm" New York wall-clock labels, drawn as UTC seconds. */
    intraday?: boolean;
    /** R69 (watch page only): the chosen layers, already cut to the dates shown, each with its pane label. */
    layers?: ChartLayer[];
    /** R70 (watch page only): the drawings on this symbol and line, the tool picked, and where changes go. */
    draw?: DrawProps;
    /** R79: the date under the crosshair (the data window), null when the pointer leaves. */
    onHover?: (time: string | null) => void;
};

export type DrawProps = {
    items: Drawing[];
    tool: DrawTool;
    magnet: boolean;
    symbol: string;
    basis: Basis;
    onCreate: (d: Drawing) => void;
    onUpdate: (d: Drawing) => void;
    onDelete: (id: string) => void;
    /** A line is finished: the toolbar goes back to the pointer. */
    onToolDone: () => void;
    textLabel: string;
    /** R79: the daily sessions, for the measure tool's trading-day count. */
    sessions?: readonly string[];
};

export type ChartLayer = { out: LayerOut; label: ReactNode };

const fmtCompact = (v: number) => {
    const a = Math.abs(v);
    return a >= 1e9 ? `${(v / 1e9).toFixed(1)}B` : a >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(v / 1e3).toFixed(0)}K` : v.toFixed(0);
};
const paneFormat = (f: LayerOut['format']) => (v: number) =>
    f === 'pct' ? `${v.toFixed(1)}%` : f === 'vol' ? fmtCompact(v) : f === 'money' ? `$${fmtCompact(v)}` : f === 'ratio' ? v.toFixed(3) : v.toFixed(2);
const styleOf = (s: LayerLine['style']) => (s === 'dashed' ? LineStyle.Dashed : s === 'dotted' ? LineStyle.Dotted : LineStyle.Solid);

const toTime = (t: string, intraday: boolean): Time => (intraday ? (Math.floor(Date.parse(`${t}:00Z`) / 1000) as Time) : (t as Time));

// A quote usually changes only the last point of each line. Keep the canvas, zoom,
// drawing handles and crosshair. A different window, annotation or older bar rebuilds normally.
type PlotPoint = { time: string; value: number; up?: boolean } | { time: string; open: number; high: number; low: number; close: number };
type Frame = { key: string; rows: PlotPoint[][]; writers: ((p: PlotPoint) => void)[]; remove: () => void };

function sameHistory(old: PlotPoint[], next: PlotPoint[]) {
    if (old.length !== next.length || old.at(-1)?.time !== next.at(-1)?.time) return false;
    for (let i = 0; i < old.length - 1; ++i) {
        const a = old[i], b = next[i];
        if (a === b) continue;
        if (a.time !== b.time) return false;
        if ('value' in a && 'value' in b) {
            if (a.value !== b.value || a.up !== b.up) return false;
        } else if ('close' in a && 'close' in b) {
            if (a.close !== b.close || a.open !== b.open || a.high !== b.high || a.low !== b.low) return false;
        } else return false;
    }
    return true;
}

export default function PriceChart({ spec, height, locale, details, intraday = false, layers, draw, onHover }: PriceChartProps) {
    const tm = useTranslations('Watch.measure');
    const hoverRef = useRef(onHover);
    const measuring = useRef(false);
    const [meas, setMeas] = useState<{ a: DrawPoint & XY; b: DrawPoint & XY } | null>(null);
    const host = useRef<HTMLDivElement>(null);
    const chartRef = useRef<IChartApi | null>(null);
    const [hover, setHover] = useState<{ x: number; lines: string[] } | null>(null);
    const panes = (layers ?? []).filter((l) => drawsPane(l.out));
    const total = height + panes.length * PANE_HEIGHT;
    const [paneTops, setPaneTops] = useState<number[]>([]);
    // R70: drawing state lives in refs (the pointer moves faster than React renders); the primitive paints it
    const drawRef = useRef(draw);
    const prim = useRef<DrawingsPrimitive | null>(null);
    const mainRef = useRef<ISeriesApi<SeriesType> | null>(null);
    const pending = useRef<{ kind: DrawingKind; first: DrawPoint } | null>(null);
    const drag = useRef<{ orig: Drawing; part: 'point' | 'body'; index: number; x: number; y: number } | null>(null);
    const [textAt, setTextAt] = useState<{ x: number; y: number; point: DrawPoint; edit?: Drawing } | null>(null);
    const drawOn = !!draw;
    useEffect(() => { drawRef.current = draw; hoverRef.current = onHover; });
    const [profileBars, setProfileBars] = useState<{ right: number; bars: { top: number; height: number; width: number }[] }>({ right: 0, bars: [] });

    const previous = useRef<Frame | null>(null);
    useEffect(() => () => { previous.current?.remove(); previous.current = null; }, []);
    useEffect(() => {
        const el = host.current;
        if (!el) return;
        const outputs = (layers ?? []).map(l => l.out);
        const rows: PlotPoint[][] = [
            ...(spec.candles ? [spec.candles] : []), ...spec.lines.map(l => l.data),
            ...outputs.filter(o => o.where === 'main' && !o.empty).flatMap(o => o.lines.filter(l => l.data.length).map(l => l.data)),
            ...outputs.filter(drawsPane).flatMap(o => o.lines.filter(l => l.data.length).map(l => l.data)),
        ];
        const key = JSON.stringify([locale, intraday, height, drawOn, spec.interval, spec.percent, spec.logScale,
            !!spec.candles, spec.markers, spec.priceLines, spec.lines.map(l => [l.id, l.kind, l.main]),
            outputs.map(o => ({ ...o, lines: o.lines.map(l => ({ ...l, data: !!l.data.length })) }))]);
        const prior = previous.current;
        if (!details && !spec.band && prior?.key === key && prior.rows.length === rows.length &&
            rows.length === prior.writers.length && rows.every((r, i) => sameHistory(prior.rows[i], r))) {
            rows.forEach((r, i) => {
                const p = r.at(-1);
                if (p && JSON.stringify(p) !== JSON.stringify(prior.rows[i].at(-1))) prior.writers[i](p);
            });
            prior.rows = rows;
            return;
        }
        prior?.remove();
        previous.current = null;
        const writers: Frame['writers'] = [];
        const track = (s: ISeriesApi<SeriesType>, histogram = false) => writers.push(p => {
            const time = toTime(p.time, intraday);
            if ('close' in p) s.update({ ...p, time });
            else s.update({ time, value: p.value, ...(histogram ? { color: (p.up ?? p.value >= 0) ? C.up : C.down } : {}) });
        });
        const pct = spec.percent;
        const fmtPrice = (v: number) => (pct ? `${v > 0 ? '+' : ''}${v.toFixed(1)}%` : v >= 1000 ? v.toFixed(0) : v.toFixed(2));
        const chart = createChart(el, {
            autoSize: true,
            layout: { background: { type: ColorType.Solid, color: C.bg }, textColor: C.text, attributionLogo: false, fontSize: 11 },
            grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
            rightPriceScale: { borderColor: C.border, mode: spec.logScale && !pct ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal },
            timeScale: { borderColor: C.border, timeVisible: intraday, secondsVisible: false },
            crosshair: { mode: CrosshairMode.Magnet },
            localization: { locale, priceFormatter: fmtPrice },
            handleScale: { axisPressedMouseMove: { time: true, price: false } },
        });
        chartRef.current = chart;

        // The normal range first, under everything: the upper edge filled, the lower edge filled with the background
        if (spec.band) {
            const upper = chart.addSeries(AreaSeries, { lineColor: C.bandLine, lineWidth: 1, lineStyle: LineStyle.Dashed, topColor: C.band, bottomColor: C.band, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
            upper.setData(spec.band.upper.map((p) => ({ time: toTime(p.time, intraday), value: p.value })));
            const lower = chart.addSeries(AreaSeries, { lineColor: C.bandLine, lineWidth: 1, lineStyle: LineStyle.Dashed, topColor: C.bg, bottomColor: C.bg, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
            lower.setData(spec.band.lower.map((p) => ({ time: toTime(p.time, intraday), value: p.value })));
        }

        let markerHost: ISeriesApi<SeriesType> | null = null;
        let mainLine: ISeriesApi<SeriesType> | null = null;
        if (spec.candles) {
            const s = chart.addSeries(CandlestickSeries, { upColor: C.up, downColor: C.down, borderVisible: false, wickUpColor: C.up, wickDownColor: C.down, priceLineVisible: false });
            s.setData(spec.candles.map((c) => ({ time: toTime(c.time, intraday), open: c.open, high: c.high, low: c.low, close: c.close })));
            track(s);
            markerHost = s;
        }
        spec.lines.forEach((l, i) => {
            const s = chart.addSeries(LineSeries, {
                color: lineColor(l.kind, i), lineWidth: l.main ? 2 : 1, priceLineVisible: false, lastValueVisible: l.main || l.kind === 'compare',
                crosshairMarkerVisible: true,
            });
            s.setData(l.data.map((p) => ({ time: toTime(p.time, intraday), value: p.value })));
            track(s);
            if (l.kind === 'price' && !markerHost) markerHost = s;
            if (l.main && !mainLine) mainLine = s;
        });
        // assigned inside the forEach above, which TypeScript does not follow. Without a price line or candles (the
        // watch chart on a total-return line) the markers go on the main line.
        const host2 = (markerHost ?? mainLine) as ISeriesApi<SeriesType> | null;
        if (host2) {
            for (const p of spec.priceLines) {
                const st = priceLineStyle[p.kind];
                host2.createPriceLine({ price: p.price, color: st.color, lineWidth: 1, lineStyle: st.style, axisLabelVisible: true, title: p.label });
            }
            if (spec.markers.length) {
                createSeriesMarkers(host2, spec.markers.map((m) => {
                    const st = markerStyle[m.kind];
                    return m.kind === 'buy' && m.price
                        ? { time: toTime(m.time, intraday), position: 'atPriceMiddle' as const, price: m.price, color: st.color, shape: st.shape, size: 0.8 }
                        : { time: toTime(m.time, intraday), position: st.position === 'atPriceMiddle' ? 'belowBar' as const : st.position, color: st.color, shape: st.shape, size: 0.6 };
                }));
            }
        }
        // R69: lines over the price (pane 0), then one pane per layer under it, each line coloured in turn
        const drawn = layers ?? [];
        const mainHost = host2;
        mainRef.current = host2;
        if (drawOn && host2) {
            const p = new DrawingsPrimitive();
            p.dates = spec.candles ? spec.candles.map((c) => c.time) : spec.lines.find((l) => l.main)?.data.map((d) => d.time) ?? [];
            p.items = drawRef.current?.items ?? [];
            host2.attachPrimitive(p);
            prim.current = p;
        }
        let colour = 0;
        for (const { out } of drawn) {
            if (out.where !== 'main' || out.empty) continue;
            const c = LAYER_COLORS[colour++ % LAYER_COLORS.length];
            for (const l of out.lines) {
                if (!l.data.length) continue;
                const s = chart.addSeries(LineSeries, { color: c, lineWidth: 1, lineStyle: styleOf(l.style), priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
                s.setData(l.data.map((p) => ({ time: toTime(p.time, intraday), value: p.value })));
                track(s);
            }
        }
        const paneLayers = drawn.filter((l) => drawsPane(l.out));
        paneLayers.forEach(({ out }, k) => {
            const pane = k + 1;
            const formatter = paneFormat(out.format);
            const priceFormat = { type: 'custom' as const, formatter, minMove: 0.0001 };
            let first: ISeriesApi<SeriesType> | null = null;
            out.lines.forEach((l, j) => {
                if (!l.data.length) return;
                const c = out.lines.length > 1 && l.colorIndex === undefined && out.kind !== 'macd'
                    ? LAYER_COLORS[j % LAYER_COLORS.length]
                    : out.kind === 'drawdown' || out.kind === 'rollret' || out.kind === 'rollvol'
                        ? (l.colorIndex !== undefined ? C.compare[l.colorIndex % C.compare.length] : C.trPost)
                        : LAYER_COLORS[(l.colorIndex ?? 0) % LAYER_COLORS.length];
                const time = (t: string) => toTime(t, intraday);
                let s: ISeriesApi<SeriesType>;
                if (l.kind === 'histogram') {
                    s = chart.addSeries(HistogramSeries, { priceFormat, priceLineVisible: false, lastValueVisible: false, base: 0 }, pane);
                    s.setData(l.data.map((p) => ({ time: time(p.time), value: p.value, color: (p.up ?? p.value >= 0) ? C.up : C.down })));
                } else if (l.kind === 'area') {
                    s = chart.addSeries(AreaSeries, { lineColor: c, lineWidth: 1, topColor: `${c}40`, bottomColor: `${c}08`, invertFilledArea: out.kind === 'drawdown', priceFormat, priceLineVisible: false, lastValueVisible: true }, pane);
                    s.setData(l.data.map((p) => ({ time: time(p.time), value: p.value })));
                } else {
                    s = chart.addSeries(LineSeries, { color: c, lineWidth: 1, lineStyle: styleOf(l.style), priceFormat, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: true }, pane);
                    s.setData(l.data.map((p) => ({ time: time(p.time), value: p.value })));
                }
                track(s, l.kind === 'histogram');
                first ??= s;
            });
            if (first) for (const lv of out.levels ?? []) (first as ISeriesApi<SeriesType>).createPriceLine({ price: lv, color: C.border, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' });
        });
        if (paneLayers.length) {
            const ps = chart.panes();
            ps[0]?.setStretchFactor(height);
            for (let i = 1; i < ps.length; i++) ps[i].setStretchFactor(PANE_HEIGHT);
        }
        chart.timeScale().fitContent();

        // Pane labels sit at each pane's top left; the volume profile's bars at the main pane's right edge
        const profile = drawn.find((l) => l.out.profile?.length)?.out.profile ?? null;
        const place = () => {
            const ps = chart.panes();
            const tops: number[] = [];
            let y = 0;
            for (const p of ps) { tops.push(y); y += p.getHeight() + 1; }
            setPaneTops(tops.slice(1));
            if (profile && mainHost) {
                const max = Math.max(...profile.map((b) => b.volume), 1);
                const width = (ps[0]?.getHTMLElement()?.clientWidth ?? el.clientWidth) * 0.22;
                setProfileBars({ right: chart.priceScale('right').width(), bars: profile.map((b) => {
                    const a = mainHost.priceToCoordinate(b.high);
                    const z = mainHost.priceToCoordinate(b.low);
                    return a === null || z === null ? null : { top: Math.min(a, z), height: Math.max(1, Math.abs(z - a) - 1), width: (b.volume / max) * width };
                }).filter((b): b is { top: number; height: number; width: number } => b !== null) });
            } else setProfileBars({ right: 0, bars: [] });
        };
        const frame = drawn.length ? requestAnimationFrame(place) : 0;
        if (profile) chart.timeScale().subscribeVisibleLogicalRangeChange(place);

        const lookup = details ?? {};
        chart.subscribeCrosshairMove((param) => {
            // Reverse toTime's wall-clock encoding. A New York minute key is never a viewer-local instant.
            const key = typeof param.time === 'string' ? param.time
                : intraday && typeof param.time === 'number' ? new Date(param.time * 1000).toISOString().slice(0, 16) : null;
            const lines = key ? lookup[key] : undefined;
            setHover(lines && param.point ? { x: param.point.x, lines } : null);
            hoverRef.current?.(key && param.point ? key : null);
        });
        previous.current = { key: details || spec.band ? '' : key, rows, writers, remove: () => {
            prim.current = null;
            mainRef.current = null;
            cancelAnimationFrame(frame);
            chart.remove();
            chartRef.current = null;
        } };
    }, [spec, locale, details, intraday, layers, height, drawOn]);

    // R70: new drawings from the server or the toolbar; a tool other than the pointer stops the chart from panning
    const items = draw?.items;
    const tool = draw?.tool ?? 'select';
    useEffect(() => {
        if (!prim.current) return;
        prim.current.items = items ?? [];
        if (prim.current.selected && !prim.current.items.some((d) => d.id === prim.current!.selected)) prim.current.selected = null;
        prim.current.update();
    }, [items]);
    useEffect(() => {
        const chart = chartRef.current;
        if (!chart || !drawOn) return;
        const free = tool === 'select';
        chart.applyOptions({ handleScroll: free, handleScale: free });
        if (tool !== 'measure') setMeas(null);
        if (free) return;
        pending.current = null;
        if (prim.current) { prim.current.preview = null; prim.current.selected = null; prim.current.update(); }
    }, [tool, drawOn]);

    /** The pointer's date and price on the main pane (the magnet pulls the price to the bar's high, low or close). */
    const pointAt = useCallback((x: number, y: number): DrawPoint | null => {
        const chart = chartRef.current;
        const series = mainRef.current;
        const p = prim.current;
        if (!chart || !series || !p || !p.dates.length) return null;
        const t = chart.timeScale().coordinateToTime(x);
        const logical = chart.timeScale().coordinateToLogical(x);
        const time = typeof t === 'string' ? t : logicalToDate(p.dates, logical === null ? 0 : (logical < 0 ? 0 : p.dates.length - 1));
        const raw = series.coordinateToPrice(y);
        if (!time || raw === null) return null;
        let price: number = raw;
        if (drawRef.current?.magnet) {
            const c = spec.candles?.find((k) => k.time === time);
            const values = c ? [c.high, c.low, c.close] : spec.lines.filter((l) => l.main).flatMap((l) => l.data.filter((d) => d.time === time).map((d) => d.value));
            price = snapPrice(raw, y, values, (v) => series.priceToCoordinate(v));
        }
        return { time, price };
    }, [spec]);

    const local = (e: { clientX: number; clientY: number }) => {
        const r = host.current!.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const inMain = (y: number) => y <= (chartRef.current?.panes()[0]?.getHeight() ?? height);
    const make = (kind: DrawingKind, points: DrawPoint[], text?: string): Drawing => {
        const d = drawRef.current!;
        return { id: newDrawingId(), symbol: d.symbol, kind, basis: d.basis, points, ...(text ? { text } : {}) };
    };
    const hitAt = (x: number, y: number, touch = false) => {
        const p = prim.current;
        if (!p) return null;
        for (let i = p.items.length - 1; i >= 0; i--) {
            const d = p.items[i];
            const h = hitTest(d, d.points.map((q) => p.toXY(q)), { x, y }, { fibYs: p.fibYs(d), textBox: d.text ? { w: p.textWidth(d.text), h: 16 } : undefined, pointPx: touch ? TOUCH_POINT_PX : undefined });
            if (h) return { d, h };
        }
        return null;
    };

    const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        const d = drawRef.current;
        const p = prim.current;
        if (!d || !p || textAt) return;
        const { x, y } = local(e);
        if (!inMain(y)) return;
        if (d.tool === 'select') {
            const hit = hitAt(x, y, e.pointerType === 'touch');
            p.selected = hit?.d.id ?? null;
            if (hit) {
                chartRef.current?.applyOptions({ handleScroll: false, handleScale: false });
                drag.current = { orig: hit.d, part: hit.h.part, index: hit.h.part === 'point' ? hit.h.index : 0, x, y };
                (e.target as Element).setPointerCapture?.(e.pointerId);
            }
            p.update();
            return;
        }
        // A drawing click is ours: no focus change (it would close the note's input) and no text selection
        e.preventDefault();
        const at = pointAt(x, y);
        if (!at) return;
        if (d.tool === 'measure') {
            measuring.current = true;
            setMeas({ a: { ...at, x, y }, b: { ...at, x, y } });
            (e.target as Element).setPointerCapture?.(e.pointerId);
            return;
        }
        const kind = d.tool as DrawingKind;
        if (kind === 'text') { setTextAt({ x, y, point: at }); return; }
        if (pointsOf(kind) === 1) { d.onCreate(make(kind, [at])); d.onToolDone(); return; }
        if (!pending.current) {
            pending.current = { kind, first: at };
            p.preview = make(kind, [at, at]);
            p.update();
            return;
        }
        const done = { ...(p.preview ?? make(kind, [pending.current.first, at])), points: [pending.current.first, at] };
        pending.current = null;
        p.preview = null;
        d.onCreate(done);
        d.onToolDone();
    };
    const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        const p = prim.current;
        if (!p) return;
        const { x, y } = local(e);
        if (measuring.current) {
            const at = pointAt(x, y);
            if (at) setMeas((m) => (m ? { ...m, b: { ...at, x, y } } : m));
            return;
        }
        if (pending.current && p.preview) {
            const at = pointAt(x, y);
            if (at) { p.preview = { ...p.preview, points: [pending.current.first, at] }; p.update(); }
            return;
        }
        const g = drag.current;
        if (!g) return;
        if (g.part === 'point') {
            const at = pointAt(x, y);
            if (!at) return;
            p.preview = { ...g.orig, points: g.orig.points.map((q, i) => (i === g.index ? at : q)) };
        } else {
            const chart = chartRef.current;
            const series = mainRef.current;
            if (!chart || !series) return;
            const l0 = chart.timeScale().coordinateToLogical(g.x);
            const l1 = chart.timeScale().coordinateToLogical(x);
            const p0 = series.coordinateToPrice(g.y);
            const p1 = series.coordinateToPrice(y);
            if (l0 === null || l1 === null || p0 === null || p1 === null) return;
            p.preview = shifted(g.orig, p.dates, Math.round(l1 - l0), p1 - p0);
        }
        p.update();
    };
    const onPointerUp = () => {
        measuring.current = false;
        const g = drag.current;
        const p = prim.current;
        if (!g || !p) return;
        drag.current = null;
        if (drawRef.current?.tool === 'select') chartRef.current?.applyOptions({ handleScroll: true, handleScale: true });
        const moved = p.preview;
        p.preview = null;
        if (moved && JSON.stringify(moved.points) !== JSON.stringify(g.orig.points)) {
            p.items = p.items.map((d) => (d.id === moved.id ? moved : d));
            drawRef.current?.onUpdate(moved);
        }
        p.update();
    };
    const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
        if (drawRef.current?.tool !== 'select') return;
        const { x, y } = local(e);
        const hit = hitAt(x, y);
        if (hit?.d.kind === 'text') { const a = prim.current!.toXY(hit.d.points[0]); setTextAt({ x: a?.x ?? x, y: a?.y ?? y, point: hit.d.points[0], edit: hit.d }); }
    };

    // Esc cancels a line half drawn; Delete removes the selected one (never while typing)
    useEffect(() => {
        if (!drawOn) return;
        const onKey = (e: KeyboardEvent) => {
            const a = shortcutFor(e);
            const p = prim.current;
            if (!p || !a) return;
            if (a === 'escape') setMeas(null);
            if (a === 'escape' && (pending.current || drag.current)) {
                pending.current = null;
                drag.current = null;
                p.preview = null;
                p.update();
            } else if (a === 'delete' && p.selected) {
                e.preventDefault();
                const id = p.selected;
                p.selected = null;
                p.items = p.items.filter((d) => d.id !== id);
                p.update();
                drawRef.current?.onDelete(id);
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [drawOn]);

    const submitText = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const value = String(new FormData(e.currentTarget).get('note') ?? '').trim();
        const at = textAt;
        setTextAt(null);
        const d = drawRef.current;
        if (!at || !d) return;
        if (at.edit) {
            if (!value) d.onDelete(at.edit.id);
            else if (value !== at.edit.text) d.onUpdate({ ...at.edit, text: value });
        } else if (value) d.onCreate(make('text', [at.point], value));
        d.onToolDone();
    };

    return (
        <div className="relative w-full" style={{ height: total }}>
            <div ref={host} className={cn('absolute inset-0', draw && draw.tool !== 'select' && 'cursor-crosshair')}
                {...(draw ? { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onDoubleClick, 'data-draw-tool': draw.tool } : {})} />
            {meas && (meas.a.x !== meas.b.x || meas.a.y !== meas.b.y) && <MeasureBox m={meas} sessions={draw?.sessions ?? []} t={tm} />}
            {textAt && (
                <form onSubmit={submitText} className="absolute z-20" style={{ left: Math.max(0, textAt.x - 2), top: Math.max(0, textAt.y - 26) }} data-note-form>
                    <input name="note" autoFocus maxLength={200} defaultValue={textAt.edit?.text ?? ''} placeholder={draw?.textLabel} aria-label={draw?.textLabel}
                        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setTextAt(null); } }}
                        onBlur={(e) => { if (e.currentTarget.value.trim()) e.currentTarget.form?.requestSubmit(); }}
                        className="h-7 w-56 rounded-md border border-input bg-card px-2 text-[12.5px] shadow" />
                </form>
            )}
            {panes.map((l, i) => paneTops[i] !== undefined && (
                <div key={l.out.uid} className="absolute left-2 z-10 flex items-center gap-1 text-[11px] text-muted-foreground" style={{ top: paneTops[i] + 4 }} data-pane-label={l.out.kind}>{l.label}</div>
            ))}
            {profileBars.bars.length > 0 && (
                <div className="pointer-events-none absolute inset-y-0 z-[5]" style={{ right: profileBars.right }} data-volume-profile aria-hidden>
                    {profileBars.bars.map((b, i) => <div key={i} className="absolute right-0 rounded-l-sm bg-[#8fb4e8]/25" style={{ top: b.top, height: b.height, width: b.width }} />)}
                </div>
            )}
            {hover && (
                <div className="pointer-events-none absolute top-2 z-10 rounded-md border border-border bg-card px-2 py-1 text-[11.5px] tabular-nums shadow"
                    style={{ left: Math.max(4, Math.min(hover.x + 12, (host.current?.clientWidth ?? 300) - 220)) }}>
                    {hover.lines.map((l, i) => <p key={i}>{l}</p>)}
                </div>
            )}
        </div>
    );
}

const pct = (v: number) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(2)}%`;

/** R79: the measure tool's box: the span dragged and what it means on the current line. Not stored. */
function MeasureBox({ m, sessions, t }: { m: { a: DrawPoint & XY; b: DrawPoint & XY }; sessions: readonly string[]; t: ReturnType<typeof useTranslations<'Watch.measure'>> }) {
    const r = measure({ time: m.a.time, value: m.a.price }, { time: m.b.time, value: m.b.price }, sessions);
    const [x0, x1] = [Math.min(m.a.x, m.b.x), Math.max(m.a.x, m.b.x)];
    const [y0, y1] = [Math.min(m.a.y, m.b.y), Math.max(m.a.y, m.b.y)];
    const up = m.b.price >= m.a.price;
    return (
        <>
            <div className={cn('pointer-events-none absolute z-10 border border-dashed', up ? 'border-[#9fd7a8] bg-[#9fd7a8]/10' : 'border-[#e8a497] bg-[#e8a497]/10')}
                style={{ left: x0, top: y0, width: x1 - x0, height: Math.max(1, y1 - y0) }} aria-hidden />
            {r && (
                <div className="pointer-events-none absolute z-20 rounded-md border border-border bg-card px-2 py-1 text-[11.5px] tabular-nums shadow" style={{ left: m.b.x + 8, top: Math.max(0, m.b.y - 40) }} data-measure>
                    <p className={cn('font-semibold', up ? 'text-[#9fd7a8]' : 'text-[#e8a497]')} data-measure-change>{t('change')} {pct(r.change)} · {t('diff')} {r.diff >= 0 ? '+' : ''}{r.diff.toFixed(2)}</p>
                    <p className="text-muted-foreground">{t('sessions', { n: r.sessions })} · {t('days', { n: r.days })} · {r.annualized === null ? t('noAnnual') : t('annualized', { v: pct(r.annualized) })}</p>
                </div>
            )}
        </>
    );
}
