// R26: the stock side. One plan per stock, set by the user: a loss budget ("if this halves, the most I accept to lose
// is $X"), the number of buys (default 8, 4 to 12) and the week buying starts. Position cap = budget × 2 at cost. One
// buy a week, on the week's first trading day, of min(cap − invested, cap ÷ buys). A week with a confirmed supply event
// (lockup expiry, index add or remove) gets no order and the batch moves on a week; a skipped week is never made up.
// No price forecast and no view on any stock: the plan only spreads the user's own budget over time. Pure, so the
// order card, the calendar and tests share it. Money is integer cents.

import { valueLedger } from '@/lib/ledger/value';
import { addDays, dayOfWeek, isTradingDay } from '@/lib/nyse-calendar';
import type { EventType } from '@/lib/events/types';

export type StockPlan = {
    symbol: string;
    lossBudgetCents: number; // the most the user accepts to lose on this stock if it halves
    totalBuys: number;       // 4 to 12
    startWeek: string;       // YYYY-MM-DD; buying starts in this date's Monday-Friday week
};

export const DEFAULT_TOTAL_BUYS = 8;
export const MIN_TOTAL_BUYS = 4;
export const MAX_TOTAL_BUYS = 12;
export const MAX_STOCK_PLANS = 10;
export const MAX_LOSS_BUDGET_CENTS = 10_000_000_00; // $10M: a typo guard, not advice
export const REVIEW_DRAWDOWN = 0.3;  // below average cost by 30% or more
export const REVIEW_QUIET_DAYS = 30;
// Supply events that hold a week's order; earnings and Form 4/144 never do
export const HOLDING_EVENTS: readonly EventType[] = ['lockup_expiry', 'index_add', 'index_remove'];

const SYMBOL_RE = /^[A-Z][A-Z0-9.-]{0,9}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Position cap at cost: twice the loss budget (a halving then costs the budget). */
export const positionCapCents = (p: Pick<StockPlan, 'lossBudgetCents'>) => p.lossBudgetCents * 2;

/** One buy's amount, or 0 when the cap is reached: min(cap − invested, cap ÷ buys). */
export function perBuyCents(p: Pick<StockPlan, 'lossBudgetCents' | 'totalBuys'>, investedCents: number): number {
    const cap = positionCapCents(p);
    const room = cap - Math.max(0, investedCents);
    if (room <= 0) return 0;
    return Math.min(room, Math.floor(cap / p.totalBuys));
}

export function validStockPlan(raw: unknown): StockPlan | null {
    const x = raw as Partial<StockPlan> | null;
    if (!x || typeof x !== 'object') return null;
    const symbol = String(x.symbol ?? '').trim().toUpperCase();
    const budget = Number(x.lossBudgetCents);
    const buys = Number(x.totalBuys ?? DEFAULT_TOTAL_BUYS);
    const start = String(x.startWeek ?? '');
    if (!SYMBOL_RE.test(symbol)) return null;
    if (!Number.isInteger(budget) || budget < 100 || budget > MAX_LOSS_BUDGET_CENTS) return null;
    if (!Number.isInteger(buys) || buys < MIN_TOTAL_BUYS || buys > MAX_TOTAL_BUYS) return null;
    if (!DATE_RE.test(start) || Number.isNaN(Date.parse(`${start}T00:00:00Z`))) return null;
    return { symbol, lossBudgetCents: budget, totalBuys: buys, startWeek: weekStart(start) };
}

/** Monday of the date's week. */
export const weekStart = (date: string) => addDays(date, -((dayOfWeek(date) + 6) % 7));

/** The week's first trading day on or after `from` (default its Monday), or null when none is left that week. */
export function buyDayOfWeek(monday: string, closed: ReadonlySet<string> = new Set(), from?: string): string | null {
    for (let k = 0; k < 5; k++) {
        const d = addDays(monday, k);
        if (from && d < from) continue;
        if (isTradingDay(d, closed)) return d;
    }
    return null;
}

export type PlanFill = { executionTime?: string; action?: string; price?: number; postedDate?: string; brokerOrderId?: string; date: string; qty: number; amountCents: number; reinvestment?: boolean }; // amountCents < 0 for a buy
export type HoldingEvent = { type: EventType; date: string; quote: string; url: string };

export type StockStatus =
    | { kind: 'needsSetup'; missing: ('plan' | 'reason')[] }
    | { kind: 'done'; count: number }
    | { kind: 'capReached'; capCents: number; investedCents: number }
    | { kind: 'eventWeek'; week: string; events: HoldingEvent[]; next: { buyDate: string; index: number; count: number; amountCents: number } | null }
    | { kind: 'order'; buyDate: string; index: number; count: number; amountCents: number; capCents: number; investedCents: number };

/** Buys already made under the plan, when the status says. */
export function boughtCount(status: StockStatus): number | null {
    switch (status.kind) {
        case 'done': return status.count;
        case 'order': return status.index - 1;
        case 'eventWeek': return status.next ? status.next.index - 1 : null;
        default: return null;
    }
}

/** Cost still invested: buys add their cost, sells take back theirs at the average cost. */
export function investedCost(fills: readonly PlanFill[]): number {
    // Reuse the ledger's ordering, transfer and split rules. Older callers
    // did not pass action for zero-cash corporate actions.
    const entries = fills.map(f => ({
        ...f, symbol: 'POSITION', kind: 'fill' as const, effectiveDate: f.date,
        postedDate: f.postedDate ?? f.date, action: f.action ?? (f.amountCents === 0 ? 'CA' : ''),
    }));
    return Math.max(0, valueLedger(entries, {}).totals.costCents);
}

const holdingIn = (events: readonly HoldingEvent[], monday: string) => {
    const friday = addDays(monday, 4);
    return events.filter((e) => HOLDING_EVENTS.includes(e.type) && e.date >= monday && e.date <= friday);
};

/**
 * This week's stock order, or why there is none. `fills`: this stock's fills in the IBKR account; `events`: confirmed
 * events only (candidates never hold a week). `hasReason`: a reason card is saved.
 */
export function stockStatus(input: {
    plan: StockPlan | null;
    hasReason: boolean;
    today: string;
    fills: readonly PlanFill[];
    events: readonly HoldingEvent[];
    closed?: ReadonlySet<string>;
}): StockStatus {
    const { plan, hasReason, today, events } = input;
    const fills = input.fills.filter(f => f.date <= today);
    const closed = input.closed ?? new Set<string>();
    const missing = [...(plan ? [] : ['plan' as const]), ...(hasReason ? [] : ['reason' as const])];
    if (!plan || missing.length) return { kind: 'needsSetup', missing };
    const start = weekStart(plan.startWeek);
    const buys = fills.filter((f) => f.qty > 0 && f.amountCents < 0 && !f.reinvestment && f.date >= start);
    // A broker may split one order across executions. Without an order ID,
    // count one purchase per trade date, while investedCost uses every leg.
    const count = new Set(buys.map(f => f.brokerOrderId ? 'order:' + f.brokerOrderId : 'day:' + f.date)).size;
    if (count >= plan.totalBuys) return { kind: 'done', count: count };
    const invested = investedCost(fills);
    const capCents = positionCapCents(plan);
    const amount = perBuyCents(plan, invested);
    if (amount <= 0) return { kind: 'capReached', capCents, investedCents: invested };

    // The week to buy in: this week (or the start week), unless this week's buy is already in the ledger or no
    // trading day is left in it
    let monday = weekStart(today) < start ? start : weekStart(today);
    const boughtThisWeek = buys.some((f) => weekStart(f.date) === monday);
    let day = boughtThisWeek ? null : buyDayOfWeek(monday, closed, monday === weekStart(today) ? today : undefined);
    if (!day) { monday = addDays(monday, 7); day = buyDayOfWeek(monday, closed); }
    const order = (d: string) => ({ buyDate: d, index: count + 1, count: plan.totalBuys, amountCents: amount });

    const held = holdingIn(events, monday);
    if (held.length) {
        // The whole batch moves on: the next week without a holding event (looked up to eight weeks ahead)
        let m = addDays(monday, 7);
        let next: string | null = null;
        for (let k = 0; k < 8 && !next; k++, m = addDays(m, 7)) if (!holdingIn(events, m).length) next = buyDayOfWeek(m, closed);
        return { kind: 'eventWeek', week: monday, events: held, next: next ? order(next) : null };
    }
    return { kind: 'order', ...order(day!), capCents, investedCents: invested };
}

/** The buy dates still ahead for a plan, from its next order on (for the month calendar): one a week, event weeks
 *  skipped, as many as buys and room remain. */
export function upcomingStockBuys(status: StockStatus, plan: StockPlan | null, events: readonly HoldingEvent[], closed: ReadonlySet<string> = new Set(), investedCents = 0): string[] {
    if (!plan) return [];
    const first = status.kind === 'order' ? status : status.kind === 'eventWeek' ? status.next : null;
    if (!first) return [];
    const out: string[] = [];
    let invested = investedCents;
    let monday = weekStart(first.buyDate);
    let index = first.index;
    for (let guard = 0; index <= plan.totalBuys && guard < 60; guard++, monday = addDays(monday, 7)) {
        if (holdingIn(events, monday).length) continue;
        const day = out.length === 0 ? first.buyDate : buyDayOfWeek(monday, closed);
        if (!day) continue;
        const amount = perBuyCents(plan, invested);
        if (amount <= 0) break;
        out.push(day);
        invested += amount;
        index++;
    }
    return out;
}

// ---- Reason card (decisions) ----

export type ReasonCard = { why: string; invalidators: [string, string, string]; checklist: string[] };
export const DEFAULT_CHECKLIST_KEYS = ['invalidatorsMet', 'overBudget', 'filings'] as const;
const PRICE_WORDS = /\$|价格|股价|跌到|share price|stock price|falls? to|drops? to/i;

/** A reason-not-holding condition must be a fact about the company, never a price. */
export const mentionsPrice = (text: string) => PRICE_WORDS.test(text);

export type ReasonError = { field: 'why' } | { field: 'invalidators'; index: number; error: 'empty' | 'price' | 'long' } | { field: 'checklist' };

export function validateReason(raw: unknown): { ok: true; card: ReasonCard } | { ok: false; error: ReasonError } {
    const x = (raw ?? {}) as Partial<ReasonCard>;
    const why = typeof x.why === 'string' ? x.why.trim() : '';
    if (why.length < 3 || why.length > 1000) return { ok: false, error: { field: 'why' } };
    const inv = Array.isArray(x.invalidators) ? x.invalidators : [];
    const out: string[] = [];
    for (let i = 0; i < 3; i++) {
        const s = typeof inv[i] === 'string' ? inv[i].replace(/\s+/g, ' ').trim() : '';
        if (!s) return { ok: false, error: { field: 'invalidators', index: i, error: 'empty' } };
        if (s.length > 300) return { ok: false, error: { field: 'invalidators', index: i, error: 'long' } };
        if (mentionsPrice(s)) return { ok: false, error: { field: 'invalidators', index: i, error: 'price' } };
        out.push(s);
    }
    const list = (Array.isArray(x.checklist) ? x.checklist : []).map((s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '')).filter(Boolean);
    if (!list.length || list.length > 6 || list.some((s) => s.length > 300)) return { ok: false, error: { field: 'checklist' } };
    return { ok: true, card: { why, invalidators: out as [string, string, string], checklist: list } };
}

// ---- Review trigger ----

/** Average cost per share of what is held now (cents), or null with nothing held. */
export function averageCost(fills: readonly PlanFill[]): number | null {
    let shares = 0;
    for (const f of fills) shares += f.qty;
    if (shares <= 0) return null;
    return investedCost(fills) / shares;
}

/** Whether the review card shows: the last close is 30% or more below the average cost, and no review was answered
 *  for this stock in the last 30 days. Never a sell prompt. */
export function needsReview(input: { fills: readonly PlanFill[]; closeCents: number | null; lastReviewAt: Date | null; now: Date }): { drawdown: number } | null {
    const avg = averageCost(input.fills);
    if (avg === null || !input.closeCents || input.closeCents <= 0) return null;
    const drawdown = input.closeCents / avg - 1;
    if (drawdown > -REVIEW_DRAWDOWN) return null;
    if (input.lastReviewAt && input.now.getTime() - input.lastReviewAt.getTime() < REVIEW_QUIET_DAYS * 86_400_000) return null;
    return { drawdown };
}
