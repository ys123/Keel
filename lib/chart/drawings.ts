// R70: drawings on the watch chart (trend line, ray, horizontal and vertical line, rectangle, Fibonacci retracement,
// text). Pure: the shape of a drawing, the server's check, which ones show on the current line, and the geometry the
// chart needs to draw and to pick one under the pointer. Stored in watch_drawings (lib/chart/drawings-store.ts).

import type { Basis } from '@/lib/chart/spec';

export const DRAWING_KINDS = ['trend', 'ray', 'hline', 'vline', 'rect', 'fib', 'text'] as const;
export type DrawingKind = (typeof DRAWING_KINDS)[number];
/** R79: 'measure' is a tool too, but draws nothing that is kept. */
export const DRAW_TOOLS = ['select', ...DRAWING_KINDS, 'measure'] as const;
export type DrawTool = (typeof DRAW_TOOLS)[number];

/** How many points a kind takes: one click or two. */
export const pointsOf = (kind: DrawingKind) => (kind === 'hline' || kind === 'vline' || kind === 'text' ? 1 : 2);

export type DrawPoint = { time: string; price: number };
export type Drawing = {
    id: string;
    symbol: string;
    kind: DrawingKind;
    /** The line it was drawn on: a drawing shows only on the same line (B269). */
    basis: Basis;
    points: DrawPoint[];
    text?: string;
    style?: { color?: string };
};

export const MAX_DRAWINGS = 200;
export const MAX_TEXT = 200;
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Za-z0-9_-]{6,40}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;

/** What the server keeps of a drawing the browser sent, or null. */
export function parseDrawing(raw: unknown): Drawing | null {
    const r = raw as Partial<Drawing> | null;
    if (!r || typeof r !== 'object') return null;
    const symbol = typeof r.symbol === 'string' ? r.symbol.trim().toUpperCase() : '';
    if (typeof r.id !== 'string' || !ID.test(r.id) || !SYMBOL.test(symbol)) return null;
    if (!(DRAWING_KINDS as readonly string[]).includes(r.kind as string)) return null;
    if (r.basis !== 'post' && r.basis !== 'pre' && r.basis !== 'price') return null;
    const kind = r.kind as DrawingKind;
    if (!Array.isArray(r.points) || r.points.length !== pointsOf(kind)) return null;
    const points: DrawPoint[] = [];
    for (const p of r.points) {
        if (!p || typeof p.time !== 'string' || !DATE.test(p.time) || typeof p.price !== 'number' || !Number.isFinite(p.price)) return null;
        points.push({ time: p.time, price: p.price });
    }
    const out: Drawing = { id: r.id, symbol, kind, basis: r.basis, points };
    if (kind === 'text') {
        const text = typeof r.text === 'string' ? r.text.trim().slice(0, MAX_TEXT) : '';
        if (!text) return null;
        out.text = text;
    }
    if (r.style && typeof r.style.color === 'string' && COLOR.test(r.style.color)) out.style = { color: r.style.color };
    return out;
}

/** The drawings for the line shown, and how many sit on other lines (B269's note). Candles are the price. */
export function drawingsOn(all: readonly Drawing[], basis: Basis): { shown: Drawing[]; hidden: Partial<Record<Basis, number>> } {
    const shown: Drawing[] = [];
    const hidden: Partial<Record<Basis, number>> = {};
    for (const d of all) {
        if (d.basis === basis) shown.push(d);
        else hidden[d.basis] = (hidden[d.basis] ?? 0) + 1;
    }
    return { shown, hidden };
}

export const newDrawingId = () => `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** Fibonacci retracement prices from the first point (0%) to the second (100%). */
export const fibPrices = (a: number, b: number) => FIB_LEVELS.map((l) => ({ level: l, price: a + (b - a) * l }));

// ---- dates and the chart's logical index ----

/** The chart index of a date: the first shown date on or after it (on a weekly chart, its week's last session);
 *  a date after the last one is placed beyond the end, by sessions, so a line drawn there stays there. */
export function dateToLogical(dates: readonly string[], date: string): number | null {
    if (!dates.length) return null;
    let lo = 0;
    let hi = dates.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (dates[mid] < date) lo = mid + 1; else hi = mid;
    }
    return lo;
}

/** The date of a chart index: the nearest shown date (clamped to the first and last). */
export function logicalToDate(dates: readonly string[], logical: number): string | null {
    if (!dates.length || !Number.isFinite(logical)) return null;
    return dates[Math.min(dates.length - 1, Math.max(0, Math.round(logical)))];
}

// ---- picking a drawing under the pointer (pixel space) ----

export type XY = { x: number; y: number };
export const HIT_PX = 6;
/** R80: on a touch screen an end point is grabbed within 12 px (a 24 px target). */
export const TOUCH_POINT_PX = 12;

export function distToSegment(p: XY, a: XY, b: XY, ray = false): number {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = dx * dx + dy * dy;
    let t = len === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / len;
    t = ray ? Math.max(0, t) : Math.max(0, Math.min(1, t));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** What the pointer is on: an end point (to drag it), the shape (to move it), or nothing. `xy` are the drawing's
 *  points in pixels (null when off the chart); hline / vline use the pointer's own other coordinate. */
export function hitTest(d: Drawing, xy: (XY | null)[], p: XY, extra: { fibYs?: number[]; textBox?: { w: number; h: number }; pointPx?: number } = {}): { part: 'point'; index: number } | { part: 'body' } | null {
    for (let i = 0; i < xy.length; i++) {
        const q = xy[i];
        if (q && d.kind !== 'hline' && d.kind !== 'vline' && d.kind !== 'text' && Math.hypot(p.x - q.x, p.y - q.y) <= (extra.pointPx ?? HIT_PX + 2)) return { part: 'point', index: i };
    }
    const [a, b] = xy;
    switch (d.kind) {
        case 'hline': return a && Math.abs(p.y - a.y) <= HIT_PX ? { part: 'body' } : null;
        case 'vline': return a && Math.abs(p.x - a.x) <= HIT_PX ? { part: 'body' } : null;
        case 'text': {
            const box = extra.textBox ?? { w: 80, h: 16 };
            return a && p.x >= a.x - 2 && p.x <= a.x + box.w + 2 && p.y >= a.y - box.h && p.y <= a.y + 4 ? { part: 'body' } : null;
        }
        case 'trend':
        case 'ray': return a && b && distToSegment(p, a, b, d.kind === 'ray') <= HIT_PX ? { part: 'body' } : null;
        case 'rect': {
            if (!a || !b) return null;
            const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
            const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
            return p.x >= x0 - HIT_PX && p.x <= x1 + HIT_PX && p.y >= y0 - HIT_PX && p.y <= y1 + HIT_PX ? { part: 'body' } : null;
        }
        case 'fib': {
            if (!a || !b) return null;
            const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
            return p.x >= x0 - HIT_PX && p.x <= x1 + HIT_PX && (extra.fibYs ?? []).some((y) => Math.abs(p.y - y) <= HIT_PX) ? { part: 'body' } : null;
        }
    }
}

/** Magnet: the nearest of the bar's values (high, low, close; or the line's value) within `px` pixels, else the
 *  pointer's own price. `toY` turns a price into pixels. */
export function snapPrice(price: number, y: number, values: readonly number[], toY: (v: number) => number | null, px = 12): number {
    let best = price;
    let bestD = px + 1;
    for (const v of values) {
        const vy = toY(v);
        if (vy === null) continue;
        const d = Math.abs(vy - y);
        if (d < bestD) { bestD = d; best = v; }
    }
    return bestD <= px ? best : price;
}

/** Moving a whole drawing by a number of sessions and a price change. */
export function shifted(d: Drawing, dates: readonly string[], dLogical: number, dPrice: number): Drawing {
    return {
        ...d,
        points: d.points.map((p) => {
            const at = dateToLogical(dates, p.time) ?? 0;
            return { time: logicalToDate(dates, at + dLogical) ?? p.time, price: p.price + dPrice };
        }),
    };
}
