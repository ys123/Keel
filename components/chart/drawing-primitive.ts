// R70: the watch chart's drawings as a lightweight-charts series primitive: it draws inside the chart's own canvas,
// on top of the series, and is asked to redraw whenever the chart scrolls or zooms. The approach follows the
// library's plugin examples (trend-line, rectangle-drawing-tool, vertical-line; Apache-2.0, see THIRD_PARTY_NOTICES);
// the code here is our own. Interaction (clicks, drags, Delete) lives in PriceChart, which owns the pointer.

import type { IChartApi, ISeriesApi, ISeriesPrimitive, IPrimitivePaneView, SeriesType, Time, Logical } from 'lightweight-charts';
import { dateToLogical, fibPrices, type Drawing, type XY } from '@/lib/chart/drawings';

type Target = { useMediaCoordinateSpace: <T>(f: (scope: { context: CanvasRenderingContext2D; mediaSize: { width: number; height: number } }) => T) => T };

export const DRAW_COLOR = '#e6b35a';
const SELECTED = '#5fd3be';
const FONT = '12px ui-sans-serif, system-ui, sans-serif';

export class DrawingsPrimitive implements ISeriesPrimitive<Time> {
    private chart: IChartApi | null = null;
    private series: ISeriesApi<SeriesType> | null = null;
    private request: (() => void) | null = null;
    items: Drawing[] = [];
    preview: Drawing | null = null;
    selected: string | null = null;
    dates: readonly string[] = [];
    private readonly view: IPrimitivePaneView;

    constructor() {
        this.view = {
            zOrder: () => 'top',
            renderer: () => ({ draw: (target) => (target as unknown as Target).useMediaCoordinateSpace(({ context, mediaSize }) => this.paint(context, mediaSize.width, mediaSize.height)) }),
        };
    }

    attached(p: { chart: IChartApi; series: ISeriesApi<SeriesType>; requestUpdate: () => void }) {
        this.chart = p.chart;
        this.series = p.series;
        this.request = p.requestUpdate;
    }
    detached() {
        this.chart = null;
        this.series = null;
        this.request = null;
    }
    paneViews() { return [this.view]; }
    update() { this.request?.(); }

    /** A date and price in pixels (null when the chart can't place it). */
    toXY(p: { time: string; price: number }): XY | null {
        if (!this.chart || !this.series) return null;
        const i = dateToLogical(this.dates, p.time);
        if (i === null) return null;
        const ts = this.chart.timeScale();
        const shown = this.dates[Math.min(i, this.dates.length - 1)];
        const base = ts.timeToIndex(shown as Time, true);
        if (base === null) return null;
        const x = ts.logicalToCoordinate((base + Math.max(0, i - (this.dates.length - 1))) as unknown as Logical);
        const y = this.series.priceToCoordinate(p.price);
        return x === null || y === null ? null : { x, y };
    }
    fibYs(d: Drawing): number[] {
        if (d.kind !== 'fib' || !this.series) return [];
        return fibPrices(d.points[0].price, d.points[1].price).map((f) => this.series!.priceToCoordinate(f.price)).filter((y): y is NonNullable<typeof y> => y !== null);
    }
    textWidth(text: string): number {
        if (typeof document === 'undefined') return text.length * 7;
        const c = document.createElement('canvas').getContext('2d');
        if (!c) return text.length * 7;
        c.font = FONT;
        return c.measureText(text).width + 8;
    }

    private paint(ctx: CanvasRenderingContext2D, w: number, h: number) {
        const all = this.preview ? [...this.items.filter((d) => d.id !== this.preview!.id), this.preview] : this.items;
        for (const d of all) this.paintOne(ctx, d, w, h);
    }

    private paintOne(ctx: CanvasRenderingContext2D, d: Drawing, w: number, h: number) {
        const on = d.id === this.selected || d === this.preview;
        const color = on ? SELECTED : d.style?.color ?? DRAW_COLOR;
        const xy = d.points.map((p) => this.toXY(p));
        const [a, b] = xy;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = on ? 2 : 1.5;
        ctx.font = FONT;
        const line = (x0: number, y0: number, x1: number, y1: number) => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); };
        switch (d.kind) {
            case 'trend': if (a && b) line(a.x, a.y, b.x, b.y); break;
            case 'ray': {
                if (!a || !b) break;
                const dx = b.x - a.x;
                const dy = b.y - a.y;
                const k = dx === 0 ? 0 : (Math.max(w, 1) * 4) / Math.abs(dx);
                line(a.x, a.y, dx === 0 ? b.x : a.x + dx * k, dx === 0 ? (dy > 0 ? h : 0) : a.y + dy * k);
                break;
            }
            case 'hline': if (a) { line(0, a.y, w, a.y); ctx.fillText(d.points[0].price.toFixed(2), 4, a.y - 4); } break;
            case 'vline': if (a) line(a.x, 0, a.x, h); break;
            case 'rect': {
                if (!a || !b) break;
                ctx.globalAlpha = 0.12;
                ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
                ctx.globalAlpha = 1;
                ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
                break;
            }
            case 'fib': {
                if (!a || !b || !this.series) break;
                const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
                ctx.lineWidth = 1;
                for (const f of fibPrices(d.points[0].price, d.points[1].price)) {
                    const y = this.series.priceToCoordinate(f.price);
                    if (y === null) continue;
                    line(x0, y, x1, y);
                    ctx.fillText(`${(f.level * 100).toFixed(1)}%  ${f.price.toFixed(2)}`, x0 + 4, y - 3);
                }
                ctx.setLineDash([3, 3]);
                line(a.x, a.y, b.x, b.y);
                break;
            }
            case 'text': {
                if (!a || !d.text) break;
                const tw = this.textWidth(d.text);
                ctx.globalAlpha = 0.85;
                ctx.fillStyle = '#1f1e1a';
                ctx.fillRect(a.x - 2, a.y - 15, tw, 19);
                ctx.globalAlpha = 1;
                ctx.strokeRect(a.x - 2, a.y - 15, tw, 19);
                ctx.fillStyle = color;
                ctx.fillText(d.text, a.x + 2, a.y);
                break;
            }
        }
        // end points to drag, on the selected one
        if (on && d.kind !== 'hline' && d.kind !== 'vline' && d.kind !== 'text') {
            for (const q of xy) if (q) { ctx.beginPath(); ctx.arc(q.x, q.y, 4, 0, Math.PI * 2); ctx.fill(); }
        }
        ctx.restore();
    }
}
