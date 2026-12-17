'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
    AreaSeries, CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, LineStyle, PriceScaleMode, createChart, createSeriesMarkers,
    type IChartApi, type ISeriesApi, type SeriesMarker, type SeriesType, type Time,
} from 'lightweight-charts';
import type { ChartSpec, LineKind, MarkerKind, PriceLineSpec } from '@/lib/chart/spec';
import { LAYER_COLORS, PANE_HEIGHT, drawsPane, type LayerLine, type LayerOut } from '@/lib/chart/layers';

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
};

export type ChartLayer = { out: LayerOut; label: ReactNode };

const fmtCompact = (v: number) => {
    const a = Math.abs(v);
    return a >= 1e9 ? `${(v / 1e9).toFixed(1)}B` : a >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(v / 1e3).toFixed(0)}K` : v.toFixed(0);
};
const paneFormat = (f: LayerOut['format']) => (v: number) =>
    f === 'pct' ? `${v.toFixed(1)}%` : f === 'vol' ? fmtCompact(v) : f === 'ratio' ? v.toFixed(3) : v.toFixed(2);
const styleOf = (s: LayerLine['style']) => (s === 'dashed' ? LineStyle.Dashed : s === 'dotted' ? LineStyle.Dotted : LineStyle.Solid);

const toTime = (t: string, intraday: boolean): Time => (intraday ? (Math.floor(Date.parse(`${t}:00Z`) / 1000) as Time) : (t as Time));

export default function PriceChart({ spec, height, locale, details, intraday = false, layers }: PriceChartProps) {
    const host = useRef<HTMLDivElement>(null);
    const chartRef = useRef<IChartApi | null>(null);
    const [hover, setHover] = useState<{ x: number; lines: string[] } | null>(null);
    const panes = (layers ?? []).filter((l) => drawsPane(l.out));
    const total = height + panes.length * PANE_HEIGHT;
    const [paneTops, setPaneTops] = useState<number[]>([]);
    const [profileBars, setProfileBars] = useState<{ right: number; bars: { top: number; height: number; width: number }[] }>({ right: 0, bars: [] });

    useEffect(() => {
        const el = host.current;
        if (!el) return;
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
            markerHost = s;
        }
        spec.lines.forEach((l, i) => {
            const s = chart.addSeries(LineSeries, {
                color: lineColor(l.kind, i), lineWidth: l.main ? 2 : 1, priceLineVisible: false, lastValueVisible: l.main || l.kind === 'compare',
                crosshairMarkerVisible: true,
            });
            s.setData(l.data.map((p) => ({ time: toTime(p.time, intraday), value: p.value })));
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
        let colour = 0;
        for (const { out } of drawn) {
            if (out.where !== 'main' || out.empty) continue;
            const c = LAYER_COLORS[colour++ % LAYER_COLORS.length];
            for (const l of out.lines) {
                if (!l.data.length) continue;
                const s = chart.addSeries(LineSeries, { color: c, lineWidth: 1, lineStyle: styleOf(l.style), priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
                s.setData(l.data.map((p) => ({ time: toTime(p.time, intraday), value: p.value })));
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
            const key = typeof param.time === 'string' ? param.time : null;
            const lines = key ? lookup[key] : undefined;
            setHover(lines && param.point ? { x: param.point.x, lines } : null);
        });
        return () => {
            cancelAnimationFrame(frame);
            chart.remove();
            chartRef.current = null;
        };
    }, [spec, locale, details, intraday, layers, height]);

    return (
        <div className="relative w-full" style={{ height: total }}>
            <div ref={host} className="absolute inset-0" />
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
