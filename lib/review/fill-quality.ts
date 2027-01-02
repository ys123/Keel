// R56: fill quality. Pure: no database, no clock, no fetch (lib/review/store.ts reads and hands everything in).
// Describes what happened; it never says what to do next time.
//
// Every buy fill (both accounts, ETFs and stocks) against that day's bar:
//   vs open / vs close / vs typical = (fill − ref) ÷ ref, percent; positive = paid more. typical = (H + L + C) ÷ 3.
//   vs IEX = against that day's IEX volume-weighted average from 5-minute bars (Power only, one number stored per fill;
//            IEX volume only, not the whole market).
//   limit L = the saved ticket leg's limit for a fill LINKED to that leg (basis 'saved', C-11/L6-07 — by
//            linked fill id, never by date, so a GTC leg filling days later keeps its limit and an unlinked
//            same-day excess never borrows it; savings count only the linked share quantity);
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
// including the whole-share tightened limit (C-12). B-4: shares matter — a partial window fill leaves the
// remainder missed, a partial next buy settles only its quantity (status 'partial'), one next buy cannot
// settle two missed weeks (its quantity is allocated to the earliest first), and same-day next buys settle
// at their quantity-weighted price, never at whichever fill id sorts first. No later same-symbol buy yet: pending.
// Net effect = Σ savings − Σ missed cost (pending left out). Savings are summed unrounded and rounded once per
// total, so splitting one fill into two cannot change the total (C-25); a row's own cents are for display.
// Three scopes are kept apart (D2/B-13): every counted fill in the cycle, the fills inside ended planned windows
// (the scope the filled/planned count describes), and fills in a planned window whose week has not ended yet.

import { differenceProductCents, productCents, roundHalfAway } from '@/lib/ledger/money';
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

/** A saved leg's claim on one linked fill: its limit (cents) and the share quantity of that fill the leg
 *  covers (L6-07). Savings are counted on the covered quantity only. */
export type SavedLimitAllocation = { limit: number; shares: number };

/** Allocate saved ticket legs to their linked fills, in leg order, each leg's shares claimed by its fills
 *  in date order. Unlinked fills get nothing — a same-day excess buy is not the saved order. */
export function savedLimitAllocations(
    legs: readonly { limit: number; shares: number; fills?: readonly string[] }[],
    fills: readonly QualityFill[],
): Map<string, SavedLimitAllocation> {
    const byId = new Map(fills.map((f) => [f.id, f]));
    const out = new Map<string, SavedLimitAllocation>();
    for (const leg of legs) {
        let remaining = leg.shares;
        const ids = [...(leg.fills ?? [])].sort((a, b) =>
            (byId.get(a)?.date ?? '').localeCompare(byId.get(b)?.date ?? '') || a.localeCompare(b));
        for (const id of ids) {
            const f = byId.get(id);
            if (!f || remaining <= 0) continue;
            const shares = Math.min(f.qty, remaining);
            const prior = out.get(id);
            // A fill linked to two legs keeps the tighter limit for its covered quantity (conservative).
            out.set(id, prior
                ? { limit: Math.min(prior.limit, leg.limit), shares: Math.min(f.qty, prior.shares + shares) }
                : { limit: leg.limit, shares });
            remaining -= shares;
        }
    }
    return out;
}

/** One row per buy fill, newest first. `kindOf` tells ETFs from stocks; `iex` holds the stored IEX average per fill id.
 *  `savedLimits` maps a LINKED fill id to its saved leg's allocation (L6-07), which wins over recomputation. */
export function qualityRows(fills: readonly QualityFill[], barsBySymbol: Readonly<Record<string, readonly QualityBar[]>>, iex: ReadonlyMap<string, number | null>, kindOf: (symbol: string) => 'etf' | 'stock', isPlan: (fill: QualityFill) => boolean = () => true, savedLimits: ReadonlyMap<string, SavedLimitAllocation> = new Map()): QualityRow[] {
    const index = new Map<string, Map<string, QualityBar>>();
    return fills
        .filter((f) => f.qty > 0 && f.price > 0)
        .map((f) => {
            const bars = barsBySymbol[f.symbol] ?? [];
            let days = index.get(f.symbol);
            if (!days) index.set(f.symbol, (days = byDate(bars)));
            const bar = days.get(f.date) ?? null;
            const iexVwap = iex.get(f.id) ?? null;
            const saved = savedLimits.get(f.id);
            const lim = saved === undefined ? recomputedLimit(bars, f.date, kindOf(f.symbol)) : null;
            const limit = saved?.limit ?? lim?.L ?? null;
            const withinLimit = limit !== null ? f.price * 100 <= limit + 1e-6 : null;
            const plan = isPlan(f);
            const countedQty = saved ? Math.min(f.qty, saved.shares) : f.qty;
            // Exact decimal (L6-14): float (open-price)*qty*100 and Math.round's toward-+∞ half rounding
            // disagreed with money.ts; a negative half cent rounds away from zero like every other amount.
            // Only the linked quantity counts toward savings (L6-07).
            const exact = bar && plan && withinLimit === true ? differenceProductCents(bar.open, f.price, countedQty) : null;
            return {
                id: f.id, account: f.account, symbol: f.symbol, date: f.date, qty: f.qty, price: f.price, iexVwap,
                ...compareFill(f.price, bar, iexVwap),
                limit,
                limitBasis: saved !== undefined ? 'saved' as const : lim ? 'recomputed' as const : null,
                withinLimit,
                plan,
                savingsCents: exact === null ? null : roundHalfAway(exact),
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
    plannedShares: number | null;  // shares still missed after any partial window fill; null when unknown
    next: { date: string; price: number } | null; // first settling buy; price quantity-weighted over allocated buys
    costCents: number | null;      // settled portion's cost; null: pending or unknown (see reason)
    status: 'done' | 'partial' | 'pending' | 'unknown';
    /** shares settled by later buys / still unsettled (B-4); null when planned shares are unknown */
    settledShares: number | null;
    remainingShares: number | null;
    /** saved ticket terms, recomputed order-engine terms, or evidence without an amount */
    basis: 'saved' | 'recomputed' | 'unknown';
    /** why not fully settled; null when settled */
    reason: 'no-next-buy' | 'partial-next-buy' | 'unknown-amount' | 'unknown-limit' | null;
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

/** Every planned buy date with plan evidence and an unfilled remainder of the planned shares in its week. */
export function missedBuys(input: MissedInput): MissedBuy[] {
    // Deterministic whatever order fills were written/imported in (C-07/B-4): same-day same-symbol buys
    // are one quantity-weighted pool, so no fill id ever picks the settling price.
    const buys = input.fills.filter((f) => f.qty > 0)
        .sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol) || a.price - b.price || a.id.localeCompare(b.id));
    type Pool = { date: string; symbol: string; price: number; remaining: number };
    const pools: Pool[] = [];
    for (const f of buys) {
        const symbol = f.symbol.toUpperCase();
        const pool = pools.at(-1);
        if (pool && pool.date === f.date && pool.symbol === symbol) {
            pool.price = (pool.price * pool.remaining + f.price * f.qty) / (pool.remaining + f.qty);
            pool.remaining += f.qty;
        } else pools.push({ date: f.date, symbol, price: f.price, remaining: f.qty });
    }
    const out: MissedBuy[] = [];
    const EPS = 1e-6;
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
        const windowFills = buys.filter((f) => f.date >= date && f.date <= end && acceptable.has(f.symbol.toUpperCase()));
        const lim = evidence.legs?.length ? null : recomputedLimit(input.barsBySymbol[symbol] ?? [], date, 'etf');
        const legs = evidence.legs?.length ? [...evidence.legs]
            : evidence.amountCents !== null && lim
                ? plannedLegs(evidence.amountCents, lim.P, lim.markup, evidence.shareMode ?? input.shareMode ?? 'whole', evidence.orderType ?? input.orderType ?? 'single')
                : null;
        if (legs !== null && !legs.length) continue; // allocated, but no executable order that day (whole shares)
        // Split units taking a quantity on `onDate` back to the planned date's share basis: the product
        // of splits after the planned date up to and including that date (the cost side already converts
        // price by the same factor; quantities must convert too, or one post-split buy settles two
        // pre-split misses — regress-L3 V2).
        const splitUnits = (onDate: string): number => (input.barsBySymbol[symbol] ?? []).reduce((factor, b) =>
            b.date > date && b.date <= onDate ? factor * (b.splitFactor ?? 1) : factor, 1);
        // B-4: window fills consume planned shares (legs in order — the Day leg fills first); only the
        // remainder is missed. Another basket symbol's fill still counts as the plan having bought (its
        // share quantity is not comparable to this symbol's legs, so it fills the window whole). With
        // unknown planned shares any window fill leaves nothing measurable to call missed.
        let remainder: { limit: number; shares: number }[] | null = legs;
        if (legs) {
            if (windowFills.some((f) => f.symbol.toUpperCase() !== symbol)) continue;
            let bought = windowFills.reduce((sum, f) => {
                const units = splitUnits(f.date);
                return sum + (units > 0 && Number.isFinite(units) ? f.qty / units : 0);
            }, 0);
            remainder = [];
            for (const leg of legs) {
                const used = Math.min(leg.shares, bought);
                bought -= used;
                if (leg.shares - used > EPS) remainder.push({ limit: leg.limit, shares: leg.shares - used });
            }
            if (!remainder.length) continue;
        } else if (windowFills.length) continue;
        const plannedShares = remainder ? remainder.reduce((sum, l) => sum + l.shares, 0) : null;
        // Settle the remainder against later same-symbol buys, quantity by quantity, earliest missed
        // first: a later buy's quantity is allocated once and never settles two missed weeks (B-4).
        let costCents: number | null = null;
        let settledShares: number | null = plannedShares === null ? null : 0;
        let next: { date: string; price: number } | null = null;
        if (remainder && plannedShares !== null) {
            let need = plannedShares;
            let weightedPrice = 0;
            let weightedQty = 0; // raw shares consumed, the VWAP weight for next.price (actual fill prices)
            let cost = 0;
            // Legs are consumed in order as settling quantity arrives.
            const legQueue = remainder.map((l) => ({ ...l }));
            for (const pool of pools) {
                if (need <= EPS) break;
                if (pool.date <= end || pool.symbol !== symbol || pool.remaining <= EPS) continue;
                const units = splitUnits(pool.date);
                if (!(units > 0 && Number.isFinite(units))) continue;
                // `take` is in the planned date's share basis; the pool holds raw shares of its own
                // date's basis, so it is debited take × units (20 post-split shares settle a 10-share
                // pre-split miss exactly once, never two of them).
                const take = Math.min(pool.remaining / units, need);
                pool.remaining -= take * units;
                need -= take;
                settledShares = (settledShares ?? 0) + take;
                weightedPrice += pool.price * take * units;
                weightedQty += take * units;
                next ??= { date: pool.date, price: pool.price };
                let left = take;
                while (left > EPS && legQueue.length) {
                    const leg = legQueue[0];
                    const used = Math.min(leg.shares, left);
                    cost += used * (pool.price * units * 100 - leg.limit);
                    leg.shares -= used;
                    left -= used;
                    if (leg.shares <= EPS) legQueue.shift();
                }
            }
            if (settledShares !== null && settledShares > EPS) {
                costCents = Math.round(cost);
                if (next) next = { date: next.date, price: weightedPrice / weightedQty };
            }
        } else {
            const later = buys.find((f) => f.date > end && f.symbol.toUpperCase() === symbol) ?? null;
            next = later ? { date: later.date, price: later.price } : null;
        }
        const remainingShares = plannedShares === null ? null : Math.max(0, plannedShares - (settledShares ?? 0));
        const basis = evidence.basis ?? (evidence.legs?.length ? 'saved' : evidence.amountCents !== null ? 'recomputed' : 'unknown');
        const status: MissedBuy['status'] = plannedShares === null ? (next ? 'unknown' : 'pending')
            : remainingShares !== null && remainingShares <= EPS ? 'done'
            : (settledShares ?? 0) > EPS ? 'partial' : 'pending';
        out.push({
            date, symbol, limit: remainder?.[0]?.limit ?? lim?.L ?? null, plannedShares,
            next, costCents, status, settledShares, remainingShares,
            basis,
            reason: status === 'done' ? null : status === 'partial' ? 'partial-next-buy'
                : !next && status === 'pending' ? 'no-next-buy'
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
    let exact = 0, endedExact = 0, openExact = 0, otherExact = 0, savingsFills = 0, endedSavingsFills = 0, openFills = 0;
    for (const r of rows) {
        const v = r.savingsExactCents ?? r.savingsCents;
        if (v === null || v === undefined) continue;
        exact += v; savingsFills++;
        const w = sorted.find((x) => r.date >= x.date && r.date <= x.end);
        if (w?.ended) { endedExact += v; endedSavingsFills++; }
        else if (w) { openExact += v; openFills++; }
        else otherExact += v;
    }
    // Each scope rounds its own exact sum once (L6-14); other is never total−ended−open of rounded numbers.
    const savingsCents = roundHalfAway(exact);
    const endedSavingsCents = roundHalfAway(endedExact);
    const openSavingsCents = roundHalfAway(openExact);
    const missedCents = missed.reduce((s, m) => s + (m.costCents ?? 0), 0);
    return {
        filled: rows.length,
        planned: plannedFilled + missed.length,
        filledWindows: plannedFilled,
        missed: missed.length,
        pending: missed.filter((m) => m.status === 'pending' || m.status === 'partial').length,
        savingsCents,
        savingsFills,
        endedSavingsCents,
        endedSavingsFills,
        endedNetCents: endedSavingsCents - missedCents,
        openFills,
        openSavingsCents,
        otherSavingsCents: roundHalfAway(otherExact),
        missedCents,
        netCents: savingsCents - missedCents,
        counted: savingsFills + missed.filter((m) => m.status === 'done').length,
    };
}

export type CycleQuality = QualitySummary & { key: string };

/** Per cycle (newest first) and since the start. `cycleKey` maps a date to its cycle; `windows` attributes each
 *  counted fill to its planned window's scope (ended / still open / none) for the three-line caliber (D2/B-13). */
export function qualityByCycle(rows: readonly QualityRow[], missed: readonly MissedBuy[], plannedDates: readonly string[], cycleKey: (date: string) => string, windows: readonly QualityWindow[] = []): { cycles: CycleQuality[]; total: QualitySummary } {
    const missedDates = new Set(missed.map((m) => m.date));
    // A fill inside a planned window belongs to the window's cycle, not its own date's (L6-14): a boundary
    // window straddling the cycle line otherwise lands in the total's ended scope but the next cycle's other.
    const sortedWindows = [...windows].sort((a, b) => a.date.localeCompare(b.date));
    const rowKey = (r: QualityRow) => {
        const w = sortedWindows.find((x) => r.date >= x.date && r.date <= x.end);
        return cycleKey(w?.date ?? r.date);
    };
    const keys = new Set([...rows.map(rowKey), ...missed.map((m) => cycleKey(m.date))]);
    const plannedFilledIn = (key: string) => plannedDates.filter((d) => cycleKey(d) === key && !missedDates.has(d)).length;
    const cycles = [...keys].sort((a, b) => b.localeCompare(a)).map((key) => ({
        key,
        ...summarizeQuality(rows.filter((r) => rowKey(r) === key), missed.filter((m) => cycleKey(m.date) === key),
            plannedFilledIn(key), windows.filter((w) => cycleKey(w.date) === key)),
    }));
    const total = summarizeQuality(rows, missed, plannedDates.filter((d) => !missedDates.has(d)).length, windows);
    return { cycles, total };
}
