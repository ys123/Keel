// Behaviour measures for the single-person alternating trial (T10): focus mode on for four weeks, off for four, and so
// on, comparing page views, off-plan fills and regret. Pure functions; the events come from behavior_events.

export { planBuyDates } from '@/lib/plan-dates';

export const BLOCK_DAYS = 28;
const DAY_MS = 24 * 60 * 60 * 1000;

export type PlanFill = { id: string; date: string; symbol: string; qty: number; reinvestment?: boolean };

/**
 * Off plan: a sell (the plan only buys), a symbol that is not one of the plan's ETFs, or a trade date outside every
 * window from a planned buy date to the next one (in practice: before the first buy date). `basket`: the ETFs of the
 * policy version in force on the fill's date (R7), so a later change of basket never rewrites an old verdict.
 */
export function isOffPlanFill(fill: PlanFill, dates: string[], basket: readonly string[]): boolean {
    if (fill.qty > 0 && fill.reinvestment) return false;
    if (fill.qty < 0) return true;
    if (!basket.includes(fill.symbol)) return true;
    for (let k = 0; k + 1 < dates.length; k++) if (fill.date >= dates[k] && fill.date < dates[k + 1]) return false;
    return true;
}

export type FocusToggle = { at: number; on: boolean }; // ms
export type BlockEvent = { at: number; type: 'page_view' | 'off_plan_fill' | 'regret_score'; score?: number | null };

export type Block = {
    start: number;
    end: number;
    partial: boolean;     // the block still running
    focusShare: number;   // share of the block's time with focus mode on
    state: 'on' | 'off';
    pageViews: number;
    offPlanFills: number;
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
            regretCount: scores.length,
            regretMean: scores.length ? scores.reduce((s, x) => s + x, 0) / scores.length : null,
        });
    }
    return blocks;
}

export type StateSummary = { blocks: number; pageViews: number | null; offPlanFills: number | null; regretMean: number | null };

/** Per-block averages for focus on and off, over finished blocks only. */
export function summarize(blocks: Block[]): { on: StateSummary; off: StateSummary } {
    const of = (state: 'on' | 'off'): StateSummary => {
        const b = blocks.filter((x) => !x.partial && x.state === state);
        const avg = (f: (x: Block) => number) => (b.length ? b.reduce((s, x) => s + f(x), 0) / b.length : null);
        const scored = b.filter((x) => x.regretCount > 0);
        const regret = scored.reduce((s, x) => s + (x.regretMean ?? 0) * x.regretCount, 0);
        const n = scored.reduce((s, x) => s + x.regretCount, 0);
        return { blocks: b.length, pageViews: avg((x) => x.pageViews), offPlanFills: avg((x) => x.offPlanFills), regretMean: n ? regret / n : null };
    };
    return { on: of('on'), off: of('off') };
}
