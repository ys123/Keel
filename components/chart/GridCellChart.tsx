'use client';

import { useEffect, useRef } from 'react';
import { CandlestickSeries, ColorType, HistogramSeries, LineSeries, createChart, type Time } from 'lightweight-charts';
import type { CellPoint, GridLine } from '@/lib/chart/grid';

// R73: one small chart of the grid. Candles (price) or the total-return line, with volume bars under it when the stored
// bars have volume (R71). No crosshair, scrolling or zooming: a click on the cell opens the single chart instead. Same
// colours as components/chart/PriceChart.tsx; no indicators, drawings or heat colours in a cell (R73 "不做").
const C = { bg: '#1f1e1a', text: '#a29f96', grid: 'rgba(255,255,255,0.04)', border: '#3a3832', post: '#5fd3be', pre: '#8fb4e8', up: '#9fd7a8', down: '#e8a497', vol: 'rgba(162,159,150,0.35)' };

export default function GridCellChart({ points, line, height }: { points: CellPoint[]; line: GridLine; height: number }) {
    const host = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const el = host.current;
        if (!el || points.length < 2) return;
        const chart = createChart(el, {
            autoSize: true,
            layout: { background: { type: ColorType.Solid, color: C.bg }, textColor: C.text, attributionLogo: false, fontSize: 10 },
            grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
            rightPriceScale: { borderColor: C.border, scaleMargins: { top: 0.08, bottom: 0.22 } },
            timeScale: { borderColor: C.border, fixLeftEdge: true, fixRightEdge: true, lockVisibleTimeRangeOnResize: true },
            crosshair: { vertLine: { visible: false, labelVisible: false }, horzLine: { visible: false, labelVisible: false } },
            handleScroll: false,
            handleScale: false,
        });
        const time = (t: string) => t as Time;
        if (line === 'price') {
            const s = chart.addSeries(CandlestickSeries, { upColor: C.up, downColor: C.down, borderVisible: false, wickUpColor: C.up, wickDownColor: C.down });
            s.setData(points.map((p) => ({ time: time(p.t), open: p.o, high: p.h, low: p.l, close: p.c })));
        } else {
            const s = chart.addSeries(LineSeries, { color: line === 'pre' ? C.pre : C.post, lineWidth: 2, priceLineVisible: false });
            s.setData(points.map((p) => ({ time: time(p.t), value: line === 'pre' ? p.pre : p.post })));
        }
        if (points.some((p) => p.v !== null && p.v > 0)) {
            const v = chart.addSeries(HistogramSeries, { color: C.vol, priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
            chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
            v.setData(points.filter((p) => p.v !== null).map((p) => ({ time: time(p.t), value: p.v as number })));
        }
        chart.timeScale().fitContent();
        return () => chart.remove();
    }, [points, line]);
    return <div ref={host} style={{ height }} className="w-full" data-grid-chart />;
}
