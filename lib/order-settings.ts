// The weekly order's settings (R12): this month's amount per cycle, account cash typed on a last buy, the ETF on the
// card, a close typed by hand, order type and share mode before a policy exists, extra NYSE closures, recent symbols.
// Kept on the server per user so every browser shows the same order.
// Pure functions here; the actions in lib/actions/order-settings.actions.ts store them.
import { addDays, currentCycle, cycleOfDate, dayOfWeek, type Cycle, type FundingSchedule } from '@/lib/nyse-calendar';

/** One server-stamped change of a cycle's month amount (L6-S1). Written only by saveOrderSettings;
 *  a browser copy can never forge it (sanitizeOrderSettings drops it). */
export type MonthConfirmation = { at: string; cents: number };

export type OrderSettings = {
    revision?: number;
    month: Record<string, string>;   // cycle key -> monthly amount, dollars as typed
    /** cycle key -> amount changes, oldest first. Absent for amounts typed before this existed. */
    monthHistory?: Record<string, MonthConfirmation[]>;
    over: Record<string, string>;    // buy date -> account cash typed on the last buy
    sym: string;
    manualDate?: string;
    manual: Record<string, string>;  // symbol -> At Close typed by hand (wins until refreshed)
    plan: 'single' | 'ladder';
    mode: 'whole' | 'frac';
    closed: string[];                // extra NYSE closures added by hand
    recent: string[];
};

export const DEFAULT_ORDER_SETTINGS: OrderSettings = { month: {}, over: {}, sym: 'QQQI', manual: {}, plan: 'single', mode: 'whole', closed: [], recent: [] };
export const SYMBOL_RE = /^[A-Z][A-Z0-9.-]{0,9}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CYCLE_RE = /^\d{4}-\d{2}$/;
const AMOUNT_RE = /^\d{0,9}(\.\d{0,2})?$/;
const MAX_ENTRIES = 200;

function record(raw: unknown, keyOk: (k: string) => boolean): Record<string, string> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(-MAX_ENTRIES)) {
        const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
        if (keyOk(k) && AMOUNT_RE.test(s)) out[k] = s.replace(/^\.(?=\d)/, '0.').replace(/\.$/, '');
    }
    return out;
}

/** Anything from a browser or an old localStorage copy, made safe and complete. */
export function sanitizeOrderSettings(raw: unknown): OrderSettings {
    const s = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof OrderSettings, unknown>>;
    const sym = typeof s.sym === 'string' && SYMBOL_RE.test(s.sym) ? s.sym : DEFAULT_ORDER_SETTINGS.sym;
    return {
        month: record(s.month, (k) => CYCLE_RE.test(k)),
        over: record(s.over, (k) => DATE_RE.test(k)),
        sym,
        ...(typeof s.manualDate === 'string' && DATE_RE.test(s.manualDate) && { manualDate: s.manualDate }),
        manual: record(s.manual, (k) => SYMBOL_RE.test(k)),
        plan: s.plan === 'ladder' ? 'ladder' : 'single',
        mode: s.mode === 'frac' ? 'frac' : 'whole',
        closed: Array.isArray(s.closed) ? [...new Set(s.closed.filter((d): d is string => typeof d === 'string' && DATE_RE.test(d)))].sort().slice(-MAX_ENTRIES) : [],
        recent: Array.isArray(s.recent) ? s.recent.filter((x): x is string => typeof x === 'string' && SYMBOL_RE.test(x)).slice(0, 4) : [],
    };
}

const monthCents = (v: string | undefined): number => {
    if (!v || !AMOUNT_RE.test(v)) return 0;
    const [whole, fraction = ''] = v.split('.');
    return Number(whole || 0) * 100 + Number(fraction.padEnd(2, '0'));
};

/** Stored monthHistory, made safe (server-written, but never trust a stored shape blindly). */
export function sanitizeMonthHistory(raw: unknown): Record<string, MonthConfirmation[]> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, MonthConfirmation[]> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(-MAX_ENTRIES)) {
        if (!CYCLE_RE.test(k) || !Array.isArray(v)) continue;
        const entries = v.filter((e): e is MonthConfirmation =>
            !!e && typeof e === 'object' && typeof (e as MonthConfirmation).at === 'string' && DATE_RE.test((e as MonthConfirmation).at) &&
            Number.isSafeInteger((e as MonthConfirmation).cents) && (e as MonthConfirmation).cents >= 0)
            .map((e) => ({ at: e.at, cents: e.cents })).slice(-50);
        if (entries.length) out[k] = entries;
    }
    return out;
}

/**
 * L6-S1: stamp every month-amount change with the day it was made, so the review can tell a plan
 * confirmed before a buy week from one typed in afterwards. A legacy amount's first edit seeds its
 * old value at the epoch, keeping its past weeks' evidence exactly as grandfathered.
 */
export function nextMonthHistory(
    prevHistory: Record<string, MonthConfirmation[]>,
    prevMonth: Record<string, string>,
    nextMonth: Record<string, string>,
    today: string,
): Record<string, MonthConfirmation[]> {
    const out: Record<string, MonthConfirmation[]> = { ...prevHistory };
    for (const key of new Set([...Object.keys(prevMonth), ...Object.keys(nextMonth)])) {
        const before = monthCents(prevMonth[key]);
        const after = monthCents(nextMonth[key]);
        if (before === after) continue;
        const entries = [...(out[key] ?? (before > 0 ? [{ at: '1970-01-01', cents: before }] : []))];
        if (entries.length && entries[entries.length - 1].at === today) entries[entries.length - 1] = { at: today, cents: after };
        else entries.push({ at: today, cents: after });
        out[key] = entries.slice(-50);
    }
    return out;
}

/**
 * The month amount that was in force at a buy week's end, cents, or null when no amount had been
 * confirmed by then. No history = a legacy amount, grandfathered at its current value.
 */
export function monthEvidenceCents(
    history: readonly MonthConfirmation[] | undefined,
    currentCents: number,
    weekEnd: string,
): number | null {
    if (!history?.length) return currentCents > 0 ? currentCents : null;
    let cents: number | null = null;
    for (const e of history) if (e.at <= weekEnd) cents = e.cents;
    return cents !== null && cents > 0 ? cents : null;
}

/** True when the settings hold something a user typed (worth migrating from an old browser copy). */
export const hasUserInput = (s: OrderSettings) =>
    Object.keys(s.month).length > 0 || Object.keys(s.over).length > 0 || Object.keys(s.manual).length > 0 || s.closed.length > 0 || s.recent.length > 0;

export type Prefill = { amount: string; source: 'deposit' | 'previous'; dates?: string[] } | null;

/**
 * A suggested amount for a cycle with none yet (R12): deposits booked in its calendar month
 * (buy schedules can extend into the next month), else the previous cycle's amount. Only a suggestion: the user confirms it.
 */
export function prefillAmount(cycle: Pick<Cycle, 'key' | 'year' | 'month' | 'dates'>, month: Record<string, string>, deposits: { date: string; amountCents: number }[]): Prefill {
    if (Number(month[cycle.key]) > 0) return null;
    const mine = deposits.filter((d) => d.amountCents > 0 && d.date.slice(0, 7) === cycle.key);
    const sum = mine.reduce((s, d) => s + d.amountCents, 0);
    if (sum > 0) return { amount: (sum / 100).toFixed(2), source: 'deposit', dates: mine.map((d) => d.date).sort() };
    const [y, m] = cycle.month === 1 ? [cycle.year - 1, 12] : [cycle.year, cycle.month - 1];
    const prev = month[`${y}-${String(m).padStart(2, '0')}`];
    return Number(prev) > 0 ? { amount: prev, source: 'previous' } : null;
}

const mondayOf = (s: string) => addDays(s, -((dayOfWeek(s) + 6) % 7));

/** This week's buy date: the buy in today's Monday–Friday week (even if it has passed), else the next one. */
export function weekBuyDate(today: string, extraClosed?: ReadonlySet<string>, funding?: FundingSchedule): string | null {
    const monday = mondayOf(today);
    for (let k = 0; k < 5; k++) {
        const d = addDays(monday, k);
        if (d > today) break;
        if (cycleOfDate(d, extraClosed, funding)) return d;
    }
    return currentCycle(today, extraClosed, funding)?.next ?? null;
}

/** Non-buy day: this week's buy date has passed unplaced and the card previews the next one. The step line must
 *  name the preview date, not urge placing the past date (one trading-day judgement for steps and card). */
export function isPreviewStep(buyDate: string | null, next: string | null, today: string | null, placed: boolean): boolean {
    return !!buyDate && !!next && !!today && !placed && buyDate < today && next > today;
}

/** The instant the New York regular session opens (09:30 ET) on `date`: 13:30 UTC in summer (EDT), 14:30 UTC in winter. */
export function marketOpenInstant(date: string): { at: Date; summer: boolean } {
    for (const utcHour of [13, 14]) {
        const at = new Date(`${date}T${String(utcHour).padStart(2, '0')}:30:00Z`);
        const ny = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).format(at);
        if (ny === '09:30') return { at, summer: utcHour === 13 };
    }
    return { at: new Date(`${date}T14:30:00Z`), summer: false };
}

/** Wall-clock time in `timeZone` when the New York regular session opens (09:30 ET) on `date`. */
export function marketOpenAt(date: string, timeZone: string): { date: string; time: string; summer: boolean } {
    const { at, summer } = marketOpenInstant(date);
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
        .formatToParts(at).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${String(Number(p.hour) % 24).padStart(2, '0')}:${p.minute}`, summer };
}
