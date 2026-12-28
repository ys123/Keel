// R56: fill quality. Pure: no database, no clock, no fetch (lib/review/store.ts reads and hands everything in).
// Describes what happened; it never says what to do next time.
//
// Every buy fill (both accounts, ETFs and stocks) against that day's bar:
//   vs open / vs close / vs typical = (fill − ref) ÷ ref, percent; positive = paid more. typical = (H + L + C) ÷ 3.
//   vs IEX = against that day's IEX volume-weighted average from 5-minute bars (Power only, one number stored per fill;
//            IEX volume only, not the whole market).
//   limit L = the order card's rule recomputed from the bars known that morning (lib/order-calc.ts: previous close ×
//            (1 + markup), the window in force that day; a stock uses its own clamp and the new-listing +3%). Marked
//            "recomputed": the card itself is never stored.
//   limit savings = (open − fill) × shares, cents; only for the plan's own buys (the ETF Portfolio) that have a
//            recomputed limit and filled at or under it (test report BUG-05/06). Any other fill (off-plan, a stock, no
//            limit to compare, or above the limit, so not filled by the card's limit order) shows "—" and is left out
//            of every total, and of the protocol's limitNet.
// A planned buy date (the plan's schedule, Schwab) with no buy fill from that day to the last trading day of its week
// is a missed buy. Its cost = (price of the next buy of that symbol − that day's L) × planned shares, cents; positive =
// paid more for having missed. No later buy yet: pending. Net effect = Σ savings − Σ missed cost (pending left out).

import { productCents } from '@/lib/ledger/money';
import { addDays } from '@/lib/nyse-calendar';
import { sessionReference, capOf, gapsFromBars, markupFromGaps, markupWindowOn, stockMarkup } from '@/lib/order-calc';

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
    /** (open − fill) × shares, cents; null when not counted: off-plan, no recomputed limit, above it, or no day bar */
    savingsCents: number | null;
};

const byDate = (bars: readonly QualityBar[]) => new Map(bars.map((b) => [b.date, b]));

/** One row per buy fill, newest first. `kindOf` tells ETFs from stocks; `iex` holds the stored IEX average per fill id. */
export function qualityRows(fills: readonly QualityFill[], barsBySymbol: Readonly<Record<string, readonly QualityBar[]>>, iex: ReadonlyMap<string, number | null>, kindOf: (symbol: string) => 'etf' | 'stock', isPlan: (fill: QualityFill) => boolean = () => true): QualityRow[] {
    const index = new Map<string, Map<string, QualityBar>>();
    return fills
        .filter((f) => f.qty > 0 && f.price > 0)
        .map((f) => {
            const bars = barsBySymbol[f.symbol] ?? [];
            let days = index.get(f.symbol);
            if (!days) index.set(f.symbol, (days = byDate(bars)));
            const bar = days.get(f.date) ?? null;
            const iexVwap = iex.get(f.id) ?? null;
            const lim = recomputedLimit(bars, f.date, kindOf(f.symbol));
            const withinLimit = lim ? f.price <= lim.L / 100 : null;
            const plan = isPlan(f);
            return {
                id: f.id, account: f.account, symbol: f.symbol, date: f.date, qty: f.qty, price: f.price, iexVwap,
                ...compareFill(f.price, bar, iexVwap),
                limit: lim?.L ?? null,
                withinLimit,
                plan,
                savingsCents: bar && plan && withinLimit === true ? Math.round((bar.open - f.price) * f.qty * 100) : null,
            };
        })
        .sort((a, b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol));
}

/** (next buy price − L) × planned shares, cents. Positive = missing the day cost money. */
export const missedCostCents = (nextPriceCents: number, limitCents: number, shares: number) => Math.round((nextPriceCents - limitCents) * shares);

export type MissedBuy = {
    date: string;
    symbol: string;
    limit: number | null;          // that day's recomputed L, cents
    plannedShares: number | null;  // floor(planned amount ÷ L); null without the cycle's amount
    next: { date: string; price: number } | null;
    costCents: number | null;      // null: pending (no later buy yet) or unknown (no amount or no L)
    status: 'done' | 'pending' | 'unknown';
};

export type MissedInput = {
    /** Planned buy dates whose week has ended (oldest first) */
    dates: readonly string[];
    /** Last trading day of each date's week */
    weekEnd: (date: string) => string;
    /** Schwab buy fills */
    fills: readonly QualityFill[];
    barsBySymbol: Readonly<Record<string, readonly QualityBar[]>>;
    /** The symbol the plan would have bought that day when no later buy names it */
    plannedSymbol: (date: string) => string;
    /** The plan's amount for that buy, cents, given its limit (null: no amount typed for the cycle; 0: not a buy of the plan) */
    plannedAmount: (date: string, limitCents: number) => number | null;
};

/** Every planned buy date with no buy fill in its week (from that day to the week's last trading day). */
export function missedBuys(input: MissedInput): MissedBuy[] {
    const buys = input.fills.filter((f) => f.qty > 0).sort((a, b) => a.date.localeCompare(b.date));
    const out: MissedBuy[] = [];
    for (const [i, date] of input.dates.entries()) {
        // Two unmerged cycles can buy in the same week. A fill belongs to only one window.
        const friday = input.weekEnd(date);
        const following = input.dates[i + 1];
        const end = following && following <= friday ? addDays(following, -1) : friday;
        if (buys.some((f) => f.date >= date && f.date <= end)) continue;
        const after = buys.find((f) => f.date > end);
        const symbol = after?.symbol ?? input.plannedSymbol(date);
        const next = buys.find((f) => f.date > end && f.symbol === symbol) ?? null;
        const lim = recomputedLimit(input.barsBySymbol[symbol] ?? [], date, 'etf');
        const amount = lim ? input.plannedAmount(date, lim.L) : null;
        if (amount === 0) continue; // whole shares: the plan had fewer buys than dates this cycle, and not this one
        const plannedShares = lim && amount !== null ? Math.floor(amount / lim.L) : null;
        let costCents: number | null = null;
        if (next && lim && plannedShares !== null) {
            const units = (input.barsBySymbol[symbol] ?? []).reduce((factor, b) =>
                b.date > date && b.date <= next.date ? factor * (b.splitFactor ?? 1) : factor, 1);
            if (units > 0 && Number.isFinite(units)) {
                costCents = productCents(plannedShares, next.price * units) - plannedShares * lim.L;
            }
        }
        out.push({
            date, symbol, limit: lim?.L ?? null, plannedShares, next: next ? { date: next.date, price: next.price } : null, costCents,
            status: costCents !== null ? 'done' : !next ? 'pending' : 'unknown',
        });
    }
    return out;
}

export type QualitySummary = {
    filled: number;          // buy fills
    planned: number;         // planned buy dates (fills on plan dates + missed)
    missed: number;
    pending: number;         // missed buys still waiting for a later buy
    savingsCents: number;    // Σ limit savings
    missedCents: number;     // Σ missed cost (settled ones)
    netCents: number;        // savings − missed cost
    counted: number;         // fills with savings counted + settled missed buys (the sample behind netCents)
};

export function summarizeQuality(rows: readonly QualityRow[], missed: readonly MissedBuy[], plannedFilled: number): QualitySummary {
    const savingsCents = rows.reduce((s, r) => s + (r.savingsCents ?? 0), 0);
    const missedCents = missed.reduce((s, m) => s + (m.costCents ?? 0), 0);
    return {
        filled: rows.length,
        planned: plannedFilled + missed.length,
        missed: missed.length,
        pending: missed.filter((m) => m.status === 'pending').length,
        savingsCents,
        missedCents,
        netCents: savingsCents - missedCents,
        counted: rows.filter((r) => r.savingsCents !== null).length + missed.filter((m) => m.costCents !== null).length,
    };
}

export type CycleQuality = QualitySummary & { key: string };

/** Per cycle (newest first) and since the start. `cycleKey` maps a date to its cycle. */
export function qualityByCycle(rows: readonly QualityRow[], missed: readonly MissedBuy[], plannedDates: readonly string[], cycleKey: (date: string) => string): { cycles: CycleQuality[]; total: QualitySummary } {
    const missedDates = new Set(missed.map((m) => m.date));
    const keys = new Set([...rows.map((r) => cycleKey(r.date)), ...missed.map((m) => cycleKey(m.date))]);
    const plannedFilledIn = (key: string) => plannedDates.filter((d) => cycleKey(d) === key && !missedDates.has(d)).length;
    const cycles = [...keys].sort((a, b) => b.localeCompare(a)).map((key) => ({
        key,
        ...summarizeQuality(rows.filter((r) => cycleKey(r.date) === key), missed.filter((m) => cycleKey(m.date) === key), plannedFilledIn(key)),
    }));
    const total = summarizeQuality(rows, missed, plannedDates.filter((d) => !missedDates.has(d)).length);
    return { cycles, total };
}
