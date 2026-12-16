// R79: the watch page's tools: measure, chart templates and which event markers show. Pure.

import { parseWatchLayout, type LayerSetting, type WatchLayout, type WatchRangeKey } from '@/lib/chart/watch-layout';
import type { Interval } from '@/lib/chart/series';
import type { Basis } from '@/lib/chart/spec';

// ---- measure ----

export type Measure = { change: number; diff: number; sessions: number; days: number; annualized: number | null };

/** From a to b (dates and values on the current line): % change, difference, trading days between (by the daily
 *  sessions), calendar days and the annualized return (none under a week: too noisy to mean anything). */
export function measure(a: { time: string; value: number }, b: { time: string; value: number }, sessions: readonly string[]): Measure | null {
    if (!(a.value > 0) || !Number.isFinite(b.value)) return null;
    const [from, to] = a.time <= b.time ? [a.time, b.time] : [b.time, a.time];
    const idx = (d: string) => { let lo = 0; let hi = sessions.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sessions[m] < d) lo = m + 1; else hi = m; } return lo; };
    const n = Math.max(0, idx(to) - idx(from));
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
    const change = b.value / a.value - 1;
    const signedDays = a.time <= b.time ? days : -days;
    const annualized = days >= 7 && change > -1 && signedDays > 0 ? (1 + change) ** (365 / days) - 1 : null;
    return { change, diff: b.value - a.value, sessions: n, days, annualized };
}

// ---- templates (user_prefs.watchTemplates) ----

export const MAX_TEMPLATES = 20;
export const MAX_TEMPLATE_NAME = 30;
export type WatchTemplate = { name: string; layers: LayerSetting[]; range: WatchRangeKey; interval: Interval; line: Basis };

/** A template the browser sent, checked with the layout's own rules; null when it isn't one. */
export function parseTemplate(raw: unknown): WatchTemplate | null {
    const r = raw as Partial<WatchTemplate> | null;
    if (!r || typeof r !== 'object') return null;
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, MAX_TEMPLATE_NAME) : '';
    if (!name) return null;
    const l = parseWatchLayout({ layers: r.layers, range: r.range, interval: r.interval, line: r.line });
    if (!l) return null;
    return { name, layers: l.layers, range: l.range, interval: l.interval, line: l.line };
}

export const parseTemplates = (raw: unknown): WatchTemplate[] =>
    Array.isArray(raw) ? raw.map(parseTemplate).filter((t): t is WatchTemplate => t !== null).slice(0, MAX_TEMPLATES) : [];

/** Saving under a name: replaces the one with that name, else adds; a 21st new name is refused (null). */
export function withTemplate(list: readonly WatchTemplate[], t: WatchTemplate): WatchTemplate[] | null {
    const i = list.findIndex((x) => x.name === t.name);
    if (i >= 0) return list.map((x, k) => (k === i ? t : x));
    return list.length >= MAX_TEMPLATES ? null : [...list, t];
}

/** What applying a template changes: layers, range, interval, line. Drawings and everything else stay. */
export const applyTemplate = (t: WatchTemplate): Partial<WatchLayout> => ({ layers: t.layers, range: t.range, interval: t.interval, line: t.line });

// ---- event markers ----

export const MARKER_KINDS = ['earnings', 'dividend', 'split', 'event', 'high52', 'low52', 'note'] as const;
export type MarkerToggle = (typeof MARKER_KINDS)[number];
export { markerShown } from '@/lib/chart/spec';

export { newHighLows } from '@/lib/chart/spec';
