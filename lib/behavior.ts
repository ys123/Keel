// Behaviour measures for the single-person alternating trial (T10): focus mode on for four weeks, off for four, and so
// on, comparing page views, off-plan fills and regret. Pure functions; the events come from behavior_events.

export { planBuyDates } from '@/lib/plan-dates';

export const BLOCK_DAYS = 28;
const DAY_MS = 24 * 60 * 60 * 1000;

export type PlanFill = {
    id: string; date: string; symbol: string; qty: number; reinvestment?: boolean;
    /** C-14: the planned quantity of the recorded order this fill is linked to (the credential). Absent/null
     *  means no order-link evidence: an in-window buy then cannot be told apart from a same-day extra buy. */
    linkedQty?: number | null;
};

export type FillClass = 'on' | 'off' | 'unknown';

/**
 * C-14: classify a fill instead of forcing a yes/no. Off plan is certain for a sell (the plan only buys), a
 * symbol outside the basket, a date before the first buy window, or a linked fill larger than its recorded
 * order (same-day excess). An in-window basket buy with an order link within its planned quantity is on plan.
 * Without a link credential it is 'unknown' — previously it counted as zero deviation, so buying 3 planned
 * shares plus 30 extra the same day read as perfect discipline. `basket`: the ETFs of the policy version in
 * force on the fill's date (R7), so a later change of basket never rewrites an old verdict.
 */
export function classifyPlanFill(fill: PlanFill, dates: string[], basket: readonly string[]): FillClass {
    if (fill.qty > 0 && fill.reinvestment) return 'on';
    if (fill.qty < 0) return 'off';
    if (!basket.includes(fill.symbol)) return 'off';
    let inWindow = false;
    for (let k = 0; k + 1 < dates.length; k++) if (fill.date >= dates[k] && fill.date < dates[k + 1]) inWindow = true;
    if (!inWindow) return 'off';
    if (fill.linkedQty === undefined || fill.linkedQty === null) return 'unknown';
    return fill.qty <= fill.linkedQty + 1e-6 ? 'on' : 'off';
}

type StoredTicketLeg = { limit?: unknown; hundredths?: unknown; reserved?: unknown; fills?: unknown };

/**
 * B-5 (L6-01): planned quantity per linked fill, from order_placed events as they are actually stored:
 * `data.ticket` is the leg ARRAY itself (lib/order-ticket.ts StoredLeg[]; the {legs} object shape was a
 * misreading that left linkedQty permanently empty and every planned buy 'unknown'). An amount leg
 * (hundredths null) plans reserved/limit shares. Per fill, the quantity still unclaimed by earlier fills
 * of the same leg, so split fills share the leg's quantity and a same-day excess beyond it classifies
 * off plan instead of hiding in the split.
 */
export function linkedQtyByFill(
    placed: readonly { data?: unknown }[],
    fills: readonly { id: string; date: string; qty: number }[],
): Map<string, number> {
    const fillById = new Map(fills.map((f) => [f.id, f]));
    const linkedQty = new Map<string, number>();
    for (const e of placed) {
        const ticket = (e.data as { ticket?: unknown } | undefined)?.ticket;
        const legs: StoredTicketLeg[] = Array.isArray(ticket) ? ticket
            : Array.isArray((ticket as { legs?: unknown } | undefined)?.legs)
                ? (ticket as { legs: StoredTicketLeg[] }).legs : [];
        for (const leg of legs) {
            const planned = typeof leg.hundredths === 'number' && leg.hundredths > 0 ? leg.hundredths / 100
                : typeof leg.reserved === 'number' && typeof leg.limit === 'number' && leg.limit > 0
                    ? leg.reserved / leg.limit : null;
            if (planned === null || !Array.isArray(leg.fills)) continue;
            let remaining = planned;
            const ids = leg.fills.filter((x): x is string => typeof x === 'string').sort((a, b) =>
                (fillById.get(a)?.date ?? '').localeCompare(fillById.get(b)?.date ?? '') || a.localeCompare(b));
            for (const fillId of ids) {
                linkedQty.set(fillId, (linkedQty.get(fillId) ?? 0) + remaining);
                remaining -= fillById.get(fillId)?.qty ?? 0;
            }
        }
    }
    return linkedQty;
}

/** Certain off-plan only; 'unknown' is not counted as either discipline or deviation (C-14). */
export function isOffPlanFill(fill: PlanFill, dates: string[], basket: readonly string[]): boolean {
    return classifyPlanFill(fill, dates, basket) === 'off';
}

/**
 * C-15: the focus trial starts at the first page view or focus-mode switch — and nothing else. Any other
 * rule change (display timezone, funding day, protocol snapshot, …) must not move the start and manufacture
 * extra finished blocks out of time before the trial existed.
 */
export function trialStart(events: readonly { type: string; at: number; setting?: string }[]): number | null {
    const starts = events
        .filter((e) => e.type === 'page_view' || (e.type === 'rule_change' && e.setting === 'focusMode'))
        .map((e) => e.at);
    return starts.length ? Math.min(...starts) : null;
}

export type FocusToggle = { at: number; on: boolean }; // ms
export type BlockEvent = { at: number; type: 'page_view' | 'off_plan_fill' | 'unknown_fill' | 'regret_score'; score?: number | null };

export type Block = {
    start: number;
    end: number;
    partial: boolean;     // the block still running
    focusShare: number;   // share of the block's time with focus mode on
    state: 'on' | 'off';
    pageViews: number;
    offPlanFills: number;
    unknownFills: number; // in-window buys with no order-link credential (C-14): not zero deviation
    regretCount: number;
    regretMean: number | null;
};

/** Share of [start, end) with focus on, given toggles sorted by time and the state before the first one. */
export function focusShare(toggles: FocusToggle[], start: number, end: number, initial = false): number {
    let on = initial;
    let t = start;
    let total = 0;
    for (const x of toggles) {
        if (x.at <= start) { on = x.on; continue; }
        if (x.at >= end) break;
        if (on) total += x.at - t;
        t = x.at;
        on = x.on;
    }
    if (on) total += end - t;
    return end > start ? total / (end - start) : 0;
}

/** Four-week blocks from `from` to `now`, newest last. */
export function blocksOf(events: BlockEvent[], toggles: FocusToggle[], from: number, now: number): Block[] {
    const blocks: Block[] = [];
    const sorted = [...toggles].sort((a, b) => a.at - b.at);
    for (let start = from; start < now; start += BLOCK_DAYS * DAY_MS) {
        const end = start + BLOCK_DAYS * DAY_MS;
        const inside = events.filter((e) => e.at >= start && e.at < end);
        const scores = inside.filter((e) => e.type === 'regret_score' && typeof e.score === 'number').map((e) => e.score as number);
        const share = focusShare(sorted, start, Math.min(end, now));
        blocks.push({
            start,
            end,
            partial: end > now,
            focusShare: share,
            state: share > 0.5 ? 'on' : 'off',
            pageViews: inside.filter((e) => e.type === 'page_view').length,
            offPlanFills: inside.filter((e) => e.type === 'off_plan_fill').length,
            unknownFills: inside.filter((e) => e.type === 'unknown_fill').length,
            regretCount: scores.length,
            regretMean: scores.length ? scores.reduce((s, x) => s + x, 0) / scores.length : null,
        });
    }
    return blocks;
}

export type StateSummary = { blocks: number; pageViews: number | null; offPlanFills: number | null; unknownFills: number; regretMean: number | null };

/** Per-block averages for focus on and off, over finished blocks only. */
export function summarize(blocks: Block[]): { on: StateSummary; off: StateSummary } {
    const of = (state: 'on' | 'off'): StateSummary => {
        const b = blocks.filter((x) => !x.partial && x.state === state);
        const avg = (f: (x: Block) => number) => (b.length ? b.reduce((s, x) => s + f(x), 0) / b.length : null);
        const scored = b.filter((x) => x.regretCount > 0);
        const regret = scored.reduce((s, x) => s + (x.regretMean ?? 0) * x.regretCount, 0);
        const n = scored.reduce((s, x) => s + x.regretCount, 0);
        const unknownFills = b.reduce((s, x) => s + x.unknownFills, 0);
        // C-14: with unidentifiable fills in the state, the off-plan average is unknown, not a low number.
        return { blocks: b.length, pageViews: avg((x) => x.pageViews), offPlanFills: unknownFills ? null : avg((x) => x.offPlanFills), unknownFills, regretMean: n ? regret / n : null };
    };
    return { on: of('on'), off: of('off') };
}
