// R56: fill quality. Pure: no database, no clock, no fetch (lib/review/store.ts reads and hands everything in).
// Describes what happened; it never says what to do next time.
//
// Every buy fill (both accounts, ETFs and stocks) against that day's bar:
//   vs open / vs close / vs typical = (fill − ref) ÷ ref, percent; positive = paid more. typical = (H + L + C) ÷ 3.
//   vs IEX = against that day's IEX volume-weighted average from 5-minute bars (Power only, one number stored per fill;
//            IEX volume only, not the whole market).
//   limit L = the saved ticket's limit when the user marked that day's order with its terms (basis 'saved', C-11);
//            otherwise the order card's rule recomputed from the bars known that morning (lib/order-calc.ts:
//            previous close × (1 + markup), the window in force that day; a stock uses its own clamp and the
//            new-listing +3%), basis 'recomputed' — an assumption, labelled as such wherever it is shown.
//   limit savings = (open − fill) × shares, cents; only for the plan's own buys (the ETF Portfolio) that have a
//            recomputed limit and filled at or under it (test report BUG-05/06). Any other fill (off-plan, a stock, no
//            limit to compare, or above the limit, so not filled by the card's limit order) shows "—" and is left out
//            of every total, and of the protocol's limitNet.
// A planned buy date (the plan's schedule, Schwab) with no buy fill of the planned symbol from that day to the last
// trading day of its week is a missed buy — but only when there is evidence a plan existed for that date: a confirmed
// month amount allocated to it, a saved/marked order, or a plan fill in the same cycle. A bare calendar date (month
// amount never confirmed, whole-share allocation of zero) is not in the denominator at all (D3/B-14); evidence with
// an unknown amount stays in, labelled unknown, never as zero. The planned symbol comes from the plan, never from
// whichever fill happens to be written first afterwards, and only a later buy of the same symbol settles the cost
// (C-07): cost = Σ legs (next same-symbol price − leg limit) × leg shares, cents; positive = paid more for having
// missed. Legs are the saved ticket's when there is one (C-11), else the order engine's for the allocated amount —
// including the whole-share tightened limit (C-12). No later same-symbol buy yet: pending.
// Net effect = Σ savings − Σ missed cost (pending left out). Savings are summed unrounded and rounded once per
// total, so splitting one fill into two cannot change the total (C-25); a row's own cents are for display.
// Three scopes are kept apart (D2/B-13): every counted fill in the cycle, the fills inside ended planned windows
// (the scope the filled/planned count describes), and fills in a planned window whose week has not ended yet.

import { productCents } from '@/lib/ledger/money';
import { addDays } from '@/lib/nyse-calendar';
import { sessionReference, capOf, gapsFromBars, ladderFor, markupFromGaps, markupWindowOn, orderFor, stockMarkup, type ShareMode } from '@/lib/order-calc';

export type QualityBar = { date: string; open: number; high: number; low: number; close: number; splitFactor?: number; divCash?: number };
export type QualityFill = { id: string; account: string; symbol: string; date: string; qty: number; price: number };

export function inPlanBasket(fill: QualityFill, account: string | null, targets: readonly { symbol: string }[] | undefined, fallback: string) {
    return fill.account === account && (targets?.length
        ? targets.some(t => t.symbol.toUpperCase() === fill.symbol.toUpperCase())
        : fill.symbol.toUpperCase() === fallback.toUpperCase());
}

export type Comparison = { vsOpenPct: number | null; vsClosePct: number | null; typical: number | null; vsTypicalPct: number | null; vsIexPct: number | null };

const pctVs = (price: number, ref: number | null | undefined) => (ref && ref > 0 ? ((price - ref) / ref) * 100 : null);

/** One fill price against its day's open, close, typical price and (when there is one) the IEX average. */
export function compareFill(price: number, bar: Pick<QualityBar, 'open' | 'high' | 'low' | 'close'> | null, iexVwap: number | null = null): Comparison {
    const typical = bar ? (bar.high + bar.low + bar.close) / 3 : null;
    return {
        vsOpenPct: bar ? pctVs(price, bar.open) : null,
        vsClosePct: bar ? pctVs(price, bar.close) : null,
        typical,
        vsTypicalPct: pctVs(price, typical),
        vsIexPct: pctVs(price, iexVwap),
    };
}

/** Volume-weighted average of the day from 5-minute bars: Σ typical_i × volume_i ÷ Σ volume_i. null without volume. */
export function vwapFromIntraday(bars: readonly { high: number; low: number; close: number; volume?: number }[]): number | null {
    let pv = 0;
    let v = 0;
    for (const b of bars) {
        if (!(b.volume && b.volume > 0)) continue;
        pv += ((b.high + b.low + b.close) / 3) * b.volume;
        v += b.volume;
    }
    return v > 0 ? pv / v : null;
}

/** The limit the order card would have shown the morning of `date`, recomputed (cents), or null without the previous close. */
export function recomputedLimit(bars: readonly QualityBar[], date: string, kind: 'etf' | 'stock'): { L: number; markup: number; P: number } | null {
    let i = -1;
    for (let k = bars.length - 1; k >= 0; k--) if (bars[k].date < date) { i = k; break; }
    if (i < 0) return null;
    // A split on the fill date changes units, not the economics of yesterday's close.
    const factor = bars[i + 1]?.date === date ? bars[i + 1].splitFactor ?? 1 : 1;
    if (!Number.isFinite(factor) || factor <= 0) return null;
    const P = productCents(1, sessionReference(bars[i].close, factor, bars[i + 1]?.date === date ? bars[i + 1].divCash : 0));
    if (P <= 0) return null;
    const window = markupWindowOn(date);
    const markup = kind === 'stock' ? stockMarkup(bars, i, window) : markupFromGaps(gapsFromBars(bars, i, window));
    return { L: capOf(P, markup), markup, P };
}

export type QualityRow = Comparison & {
    id: string;
    account: string;
    symbol: string;
    date: string;
    qty: number;
    price: number;
    iexVwap: number | null;
    /** recomputed limit, cents */
    limit: number | null;
    /** the fill is at or under the recomputed limit */
    withinLimit: boolean | null;
    /** the plan's own buy (ETF Portfolio) */
    plan: boolean;
    /** (open − fill) × shares, cents, rounded for display; null when not counted: off-plan, no limit, above it, or no day bar */
    savingsCents: number | null;
    /** the same, unrounded (fractional shares can make half cents); totals round this once (C-25) */
    savingsExactCents: number | null;
    /** where `limit` came from: the saved ticket, or recomputed from bars as an assumption */
    limitBasis: 'saved' | 'recomputed' | null;
};

const byDate = (bars: readonly QualityBar[]) => new Map(bars.map((b) => [b.date, b]));

/** One row per buy fill, newest first. `kindOf` tells ETFs from stocks; `iex` holds the stored IEX average per fill id.
 *  `savedLimits` maps `${date}:${symbol}` to a saved ticket's limit (cents), which wins over recomputation (C-11). */
export function qualityRows(fills: readonly QualityFill[], barsBySymbol: Readonly<Record<string, readonly QualityBar[]>>, iex: ReadonlyMap<string, number | null>, kindOf: (symbol: string) => 'etf' | 'stock', isPlan: (fill: QualityFill) => boolean = () => true, savedLimits: ReadonlyMap<string, number> = new Map()): QualityRow[] {
    const index = new Map<string, Map<string, QualityBar>>();
    return fills
        .filter((f) => f.qty > 0 && f.price > 0)
        .map((f) => {
            const bars = barsBySymbol[f.symbol] ?? [];
            let days = index.get(f.symbol);
            if (!days) index.set(f.symbol, (days = byDate(bars)));
            const bar = days.get(f.date) ?? null;
            const iexVwap = iex.get(f.id) ?? null;
            const saved = savedLimits.get(`${f.date}:${f.symbol.toUpperCase()}`);
            const lim = saved === undefined ? recomputedLimit(bars, f.date, kindOf(f.symbol)) : null;
            const limit = saved ?? lim?.L ?? null;
            const withinLimit = limit !== null ? f.price * 100 <= limit + 1e-6 : null;
            const plan = isPlan(f);
            const exact = bar && plan && withinLimit === true ? (bar.open - f.price) * f.qty * 100 : null;
            return {
                id: f.id, account: f.account, symbol: f.symbol, date: f.date, qty: f.qty, price: f.price, iexVwap,
                ...compareFill(f.price, bar, iexVwap),
                limit,
                limitBasis: saved !== undefined ? 'saved' as const : lim ? 'recomputed' as const : null,
                withinLimit,
                plan,
                savingsCents: exact === null ? null : Math.round(exact),
                savingsExactCents: exact,
            };
        })
        .sort((a, b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol));
}

/** (next buy price − L) × planned shares, cents. Positive = missing the day cost money. */
export const missedCostCents = (nextPriceCents: number, limitCents: number, shares: number) => Math.round((nextPriceCents - limitCents) * shares);

export type MissedBuy = {
    date: string;
    symbol: string;
    limit: number | null;          // the planned order's first leg limit, cents (saved, else recomputed)
    plannedShares: number | null;  // Σ leg shares; null when the amount or the limit is unknown
    next: { date: string; price: number } | null;
    costCents: number | null;      // null: pending (no later same-symbol buy) or unknown (see reason)
    status: 'done' | 'pending' | 'unknown';
    /** saved ticket terms, recomputed order-engine terms, or evidence without an amount */
    basis: 'saved' | 'recomputed' | 'unknown';
    /** why costCents is null; null when settled */
    reason: 'no-next-buy' | 'unknown-amount' | 'unknown-limit' | null;
};

/** Evidence that a plan existed for one planned date. null from `planFor` = not in the denominator at all. */
export type PlanEvidence = {
    symbol: string;
    /** allocated amount, cents; null = a plan existed (mark / same-cycle fill) but its amount is unknown */
    amountCents: number | null;
    /** saved ticket legs; when present they are the planned order, whatever recomputation would say */
    legs?: readonly { limit: number; shares: number }[];
    basis?: 'saved' | 'recomputed' | 'unknown';
    /** order terms in force that day, for recomputed legs */
    shareMode?: ShareMode;
    orderType?: 'single' | 'ladder';
};

export type MissedInput = {
    /** Planned buy dates whose week has ended (oldest first) */
    dates: readonly string[];
    /** Last trading day of each date's week */
    weekEnd: (date: string) => string;
    /** Schwab buy fills */
    fills: readonly QualityFill[];
    barsBySymbol: Readonly<Record<string, readonly QualityBar[]>>;
    /** The symbol the plan would have bought that day (from the plan, never from a later fill) */
    plannedSymbol: (date: string) => string;
    /** The plan's amount for that buy, cents, given its limit. null = month amount never confirmed and no other
     *  evidence: the date is not a missed buy and not in the denominator (D3/B-14). 0 = whole-share allocation
     *  gave this candidate date nothing: likewise out. Ignored when `planFor` is given. */
    plannedAmount: (date: string, limitCents: number) => number | null;
    /** Full evidence per date (saved ticket / mark / confirmed allocation / same-cycle fill), or null when the
     *  date has no plan evidence. Wins over plannedSymbol/plannedAmount. */
    planFor?: (date: string) => PlanEvidence | null;
    /** Symbols whose fill inside the window counts as the plan having bought (a multi-symbol basket);
     *  defaults to just the planned symbol. Another symbol never settles the missed cost. */
    windowSymbols?: (date: string) => readonly string[];
    shareMode?: ShareMode;
    orderType?: 'single' | 'ladder';
};

/** The order engine's legs for an allocated amount at reference P with markup mk (C-12: whole-share tightening
 *  included, so the review's shares/limit are the order card's). Empty when no leg can buy. */
export function plannedLegs(amountCents: number, P: number, markup: number, shareMode: ShareMode = 'whole', orderType: 'single' | 'ladder' = 'single'): { limit: number; shares: number }[] {
    const orders = orderType === 'ladder' ? ladderFor(amountCents, P, shareMode, markup).legs : [orderFor(amountCents, P, shareMode, markup)];
    return orders.flatMap((o) => !o.ok ? [] : [{
        limit: o.L,
        shares: o.mode === 'whole' ? o.n : o.mode === 'frac' ? o.qh / 100 : o.amount / o.L,
    }]);
}

/** Every planned buy date with plan evidence and no fill of the planned symbol in its week. */
export function missedBuys(input: MissedInput): MissedBuy[] {
    // Deterministic whatever order fills were written/imported in (C-07)
    const buys = input.fills.filter((f) => f.qty > 0)
        .sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol) || a.id.localeCompare(b.id));
    const out: MissedBuy[] = [];
    for (const [i, date] of input.dates.entries()) {
        // Two unmerged cycles can buy in the same week. A fill belongs to only one window.
        const friday = input.weekEnd(date);
        const following = input.dates[i + 1];
        const end = following && following <= friday ? addDays(following, -1) : friday;

        let evidence: PlanEvidence | null;
        if (input.planFor) {
            evidence = input.planFor(date);
        } else {
            const symbol = input.plannedSymbol(date).toUpperCase();
            const lim = recomputedLimit(input.barsBySymbol[symbol] ?? [], date, 'etf');
            const amount = lim ? input.plannedAmount(date, lim.L) : null;
            evidence = amount === null || amount === 0 ? null : { symbol, amountCents: amount };
        }
        if (!evidence) continue; // unconfirmed / unallocated: not a missed buy, not in the denominator
        const symbol = evidence.symbol.toUpperCase();
        const acceptable = new Set((input.windowSymbols?.(date) ?? [symbol]).map((s) => s.toUpperCase()));
        acceptable.add(symbol);
        if (buys.some((f) => f.date >= date && f.date <= end && acceptable.has(f.symbol.toUpperCase()))) continue;

        const next = buys.find((f) => f.date > end && f.symbol.toUpperCase() === symbol) ?? null;
        const lim = evidence.legs?.length ? null : recomputedLimit(input.barsBySymbol[symbol] ?? [], date, 'etf');
        const legs = evidence.legs?.length ? [...evidence.legs]
            : evidence.amountCents !== null && lim
                ? plannedLegs(evidence.amountCents, lim.P, lim.markup, evidence.shareMode ?? input.shareMode ?? 'whole', evidence.orderType ?? input.orderType ?? 'single')
                : null;
        if (legs !== null && !legs.length) continue; // allocated, but no executable order that day (whole shares)
        const plannedShares = legs ? legs.reduce((s, l) => s + l.shares, 0) : null;
        let costCents: number | null = null;
        if (next && legs) {
            const units = (input.barsBySymbol[symbol] ?? []).reduce((factor, b) =>
                b.date > date && b.date <= next.date ? factor * (b.splitFactor ?? 1) : factor, 1);
            if (units > 0 && Number.isFinite(units)) {
                costCents = Math.round(legs.reduce((s, l) => s + l.shares * (next.price * units * 100 - l.limit), 0));
            }
        }
        const basis = evidence.basis ?? (evidence.legs?.length ? 'saved' : evidence.amountCents !== null ? 'recomputed' : 'unknown');
        out.push({
            date, symbol, limit: legs?.[0]?.limit ?? lim?.L ?? null, plannedShares,
            next: next ? { date: next.date, price: next.price } : null, costCents,
            status: costCents !== null ? 'done' : !next ? 'pending' : 'unknown',
            basis,
            reason: costCents !== null ? null : !next ? 'no-next-buy'
                : evidence.amountCents === null && !evidence.legs?.length ? 'unknown-amount' : 'unknown-limit',
        });
    }
    return out;
}

/** One planned window for scope attribution (D2/B-13): its planned date, last day, and whether its week has ended. */
export type QualityWindow = { date: string; end: string; ended: boolean };

export type QualitySummary = {
    filled: number;          // buy fills (every account/symbol in scope)
    planned: number;         // ended planned windows (filled windows + missed)
    filledWindows: number;   // ended planned windows with a fill: the numerator that matches `planned`
    missed: number;
    pending: number;         // missed buys still waiting for a later same-symbol buy
    savingsCents: number;    // Σ limit savings, every counted fill in scope, rounded once (C-25)
    savingsFills: number;    // fills behind savingsCents
    endedSavingsCents: number;   // savings inside ended planned windows: same scope as filledWindows/planned
    endedSavingsFills: number;
    endedNetCents: number;       // endedSavingsCents − missedCents (missed buys are ended windows by construction)
    openFills: number;           // counted fills in a planned window whose week has not ended yet
    openSavingsCents: number;
    otherSavingsCents: number;   // counted savings outside any planned window (unconfirmed cycle, off-window day)
    missedCents: number;     // Σ missed cost (settled ones)
    netCents: number;        // savings − missed cost
    counted: number;         // fills with savings counted + settled missed buys (the sample behind netCents)
};

export function summarizeQuality(rows: readonly QualityRow[], missed: readonly MissedBuy[], plannedFilled: number, windows: readonly QualityWindow[] = []): QualitySummary {
    const sorted = [...windows].sort((a, b) => a.date.localeCompare(b.date));
    let exact = 0, endedExact = 0, openExact = 0, savingsFills = 0, endedSavingsFills = 0, openFills = 0;
    for (const r of rows) {
        const v = r.savingsExactCents ?? r.savingsCents;
        if (v === null || v === undefined) continue;
        exact += v; savingsFills++;
        const w = sorted.find((x) => r.date >= x.date && r.date <= x.end);
        if (w?.ended) { endedExact += v; endedSavingsFills++; }
        else if (w) { openExact += v; openFills++; }
    }
    const savingsCents = Math.round(exact);
    const endedSavingsCents = Math.round(endedExact);
    const openSavingsCents = Math.round(openExact);
    const missedCents = missed.reduce((s, m) => s + (m.costCents ?? 0), 0);
    return {
        filled: rows.length,
        planned: plannedFilled + missed.length,
        filledWindows: plannedFilled,
        missed: missed.length,
        pending: missed.filter((m) => m.status === 'pending').length,
        savingsCents,
        savingsFills,
        endedSavingsCents,
        endedSavingsFills,
        endedNetCents: endedSavingsCents - missedCents,
        openFills,
        openSavingsCents,
        otherSavingsCents: savingsCents - endedSavingsCents - openSavingsCents,
        missedCents,
        netCents: savingsCents - missedCents,
        counted: savingsFills + missed.filter((m) => m.costCents !== null).length,
    };
}

export type CycleQuality = QualitySummary & { key: string };

/** Per cycle (newest first) and since the start. `cycleKey` maps a date to its cycle; `windows` attributes each
 *  counted fill to its planned window's scope (ended / still open / none) for the three-line caliber (D2/B-13). */
export function qualityByCycle(rows: readonly QualityRow[], missed: readonly MissedBuy[], plannedDates: readonly string[], cycleKey: (date: string) => string, windows: readonly QualityWindow[] = []): { cycles: CycleQuality[]; total: QualitySummary } {
    const missedDates = new Set(missed.map((m) => m.date));
    const keys = new Set([...rows.map((r) => cycleKey(r.date)), ...missed.map((m) => cycleKey(m.date))]);
    const plannedFilledIn = (key: string) => plannedDates.filter((d) => cycleKey(d) === key && !missedDates.has(d)).length;
    const cycles = [...keys].sort((a, b) => b.localeCompare(a)).map((key) => ({
        key,
        ...summarizeQuality(rows.filter((r) => cycleKey(r.date) === key), missed.filter((m) => cycleKey(m.date) === key),
            plannedFilledIn(key), windows.filter((w) => cycleKey(w.date) === key)),
    }));
    const total = summarizeQuality(rows, missed, plannedDates.filter((d) => !missedDates.has(d)).length, windows);
    return { cycles, total };
}
