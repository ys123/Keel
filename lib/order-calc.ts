// The one order calculator (requirements §3.1, §3.2, §3.6, §10). The calculator page, /plan and the Agent all call
// this module; nothing else does the arithmetic. Ported from the reference calculator (handoff calculator/index.html)
// and checked against its test vectors. All money is integer cents; prices are cents too (P = 5010 for $50.10).

export type ShareMode = 'whole' | 'frac' | 'amt';
export type OrderFail = { ok: false; reason: 'empty' | 'whole' | 'frac'; cap: number };
export type Order =
    | { ok: true; mode: 'whole'; cap: number; L: number; n: number; nCap: number; tight: boolean; reserved: number; est: number }
    | { ok: true; mode: 'frac'; cap: number; L: number; qh: number; reserved: number; est: number }   // qh = shares × 100
    | { ok: true; mode: 'amt'; cap: number; L: number; amount: number; reserved: number; est: number };

export const DEFAULT_MARKUP = 0.005;   // when there are fewer than 20 gaps
export const MARKUP_MIN = 0.003;
export const MARKUP_MAX = 0.015;
export const TIGHTEN_FLOOR = 0.002;    // whole shares: a tightened limit is never below P × 1.002
export const LADDER_WEIGHTS = [0.5, 0.3, 0.2] as const;
export const LADDER_LOW_OFFSETS = [-0.01, -0.02] as const;

/** Limit cap = floor(P × (1 + mk)), in cents. */
export const capOf = (P: number, mk: number) => Math.floor(P * (1 + mk) + 1e-6);

/** One order for C cents at reference P cents (§3.6). mMin is the whole-share tightening floor. */
export function orderFor(C: number, P: number, mode: ShareMode, mk: number, mMin = TIGHTEN_FLOOR): Order | OrderFail {
    const cap = capOf(P, mk);
    if (!Number.isSafeInteger(C) || C < 1 || !Number.isSafeInteger(P) || P < 1 || !Number.isSafeInteger(cap) || cap < 1) return { ok: false, reason: 'empty', cap };
    if (mode === 'amt') return { ok: true, mode, cap, L: cap, amount: C, reserved: C, est: C };
    if (mode === 'frac') {
        const qh = Math.floor((C * 100) / cap + 1e-9);
        if (qh < 100 || !Number.isSafeInteger(qh)) return { ok: false, reason: 'frac', cap };
        return { ok: true, mode, cap, L: cap, qh, reserved: Math.ceil((qh * cap) / 100 - 1e-9), est: Math.round((qh * P) / 100) };
    }
    const nCap = Math.floor(C / cap);
    const nMax = Math.floor(C / P);
    let n = nCap;
    let L = cap;
    let tight = false;
    if (nMax > nCap && nMax > 0) {
        const fit = Math.floor(C / nMax);
        if (fit >= Math.ceil(P * (1 + mMin) - 1e-6)) { n = nMax; L = fit; tight = true; }
    }
    if (n < 1) return { ok: false, reason: 'whole', cap };
    return { ok: true, mode, cap, L, n, nCap, tight, reserved: n * L, est: n * P };
}

/** merged: the later legs (under 1 share) whose money this leg carries, so its share of C is above its own weight. */
export type LegInfo = { leg: 1 | 2 | 3; offset: number; C: number; merged: (2 | 3)[] };
export type Ladder = { fallback: boolean; legs: ((Order | OrderFail) & LegInfo)[] };

/** Optional floor ladder (§3.7): 50% at +mk, 30% at −1%, 20% at −2%. A later leg under 1 share merges into the leg
 *  above; if leg 1 can't buy 1 share, the whole amount becomes one single order. */
export function ladderFor(C: number, P: number, mode: ShareMode, mk: number, mMin = TIGHTEN_FLOOR): Ladder {
    const offsets = [mk, LADDER_LOW_OFFSETS[0], LADDER_LOW_OFFSETS[1]];
    const cs = [Math.floor(C * LADDER_WEIGHTS[0]), Math.floor(C * LADDER_WEIGHTS[1])];
    cs.push(C - cs[0] - cs[1]);
    const merged: (2 | 3)[][] = [[], [], []];
    const legs: (Order & LegInfo)[] = [];
    for (let k = 2; k >= 1; k--) {
        const Ck = cs[k];
        const L = capOf(P, offsets[k]);
        let o: Order | null = null;
        if (!Number.isSafeInteger(L) || L < 1) o = null;
        else if (mode === 'amt') o = Ck > 0 ? { ok: true, mode, L, cap: L, amount: Ck, reserved: Ck, est: Ck } : null;
        else if (mode === 'frac') {
            const qh = Math.floor((Ck * 100) / L + 1e-9);
            o = qh >= 100 && Number.isSafeInteger(qh) ? { ok: true, mode, L, cap: L, qh, reserved: Math.ceil((qh * L) / 100 - 1e-9), est: Math.round((qh * L) / 100) } : null;
        } else {
            const n = Math.floor(Ck / L);
            o = n >= 1 && Number.isSafeInteger(n) ? { ok: true, mode, L, cap: L, n, nCap: n, tight: false, reserved: n * L, est: n * L } : null;
        }
        if (o) legs.unshift({ ...o, leg: (k + 1) as 2 | 3, offset: offsets[k], C: Ck, merged: merged[k] });
        else { cs[k - 1] += Ck; merged[k - 1] = [...merged[k - 1], (k + 1) as 2 | 3, ...merged[k]].sort() as (2 | 3)[]; }
    }
    const first = orderFor(cs[0], P, mode, mk, mMin);
    if (!first.ok) return { fallback: true, legs: [{ ...orderFor(C, P, mode, mk, mMin), leg: 1, offset: mk, C, merged: [] }] };
    return { fallback: false, legs: [{ ...first, leg: 1, offset: mk, C: cs[0], merged: merged[0] }, ...legs] };
}

/** A ladder leg's share of the buy in whole percent (its own weight plus any merged legs'): 12-17 test report N-1,
 *  where leg 2 carried leg 3's money but was still labelled 30%. */
export const legPercent = (leg: { leg: 1 | 2 | 3; merged?: readonly (2 | 3)[] }) =>
    Math.round(100 * [leg.leg, ...(leg.merged ?? [])].reduce((sum, k) => sum + LADDER_WEIGHTS[k - 1], 0));

// R55: how many opening gaps the markup looks back over. Chosen by scripts/markup-window-check.mjs with the rule fixed
// in advance (among 60 / 120 / 250 / 500 sessions, fill rate on the day >= 97%, then the lowest average price against
// the open, ties to the longer window; none -> 60). Changing it is a change of the order rule: it is part of the review
// protocol (lib/review/protocol.ts, version 2), and buy dates before MARKUP_WINDOW_SINCE keep the old window so a
// replay of an earlier week (the shadow signal, the cycle review) still uses the rule that was in force then.
// /plan, the Overview card, the stock order card and the decision chart's limit line all reach the markup through
// gapsFromBars below, so this is the one place the window is set.
export const MARKUP_WINDOW = 500;
export const MARKUP_WINDOW_BEFORE = 60;
export const MARKUP_WINDOW_SINCE = '2026-12-14';
/** Calendar days of daily bars a reference needs for MARKUP_WINDOW gaps plus the previous close (252 sessions ≈ 365 days, with room for holidays). */
export const MARKUP_HISTORY_DAYS = Math.ceil(((MARKUP_WINDOW + 1) * 365) / 252) + 14;

/** The window in force for a buy on `date` (New York date, YYYY-MM-DD). */
export const markupWindowOn = (date: string) => (date < MARKUP_WINDOW_SINCE ? MARKUP_WINDOW_BEFORE : MARKUP_WINDOW);

/** Limit markup from opening gaps (§3.1): gaps = open_t / close_{t−1} − 1, newest MARKUP_WINDOW (R55), sorted, index
 *  floor(0.95 × (N − 1)), rounded up to 0.1%, clamped to 0.3%–1.5%. Fewer than 20 gaps → 0.5%. */
export function markupFromGaps(gaps: readonly number[], bounds: { min: number; max: number } = { min: MARKUP_MIN, max: MARKUP_MAX }): number {
    if (gaps.length < 20) return DEFAULT_MARKUP;
    const sorted = [...gaps].sort((a, b) => a - b);
    const q = sorted[Math.floor(0.95 * (sorted.length - 1))];
    const pct = Math.ceil(q * 1000 - 1e-9) / 10; // percent, one decimal
    return Math.round(Math.min(bounds.max * 100, Math.max(bounds.min * 100, pct)) * 10) / 1000;
}

// R26: a stock's limit uses the same formula with a wider clamp, 0.3%–5% (an ETF stays 0.3%–1.5%). Listed fewer than
// 60 sessions: a fixed +3%.
export const STOCK_MARKUP_MIN = 0.003;
export const STOCK_MARKUP_MAX = 0.05;
export const NEW_LISTING_MARKUP = 0.03;
export const NEW_LISTING_SESSIONS = 60;

/** A stock's limit markup from its bars (oldest first) up to `lastIndex`; `window` = markupWindowOn(buy date). */
export function stockMarkup(bars: readonly { open: number; close: number; splitFactor?: number; divCash?: number }[], lastIndex = bars.length - 1, window = MARKUP_WINDOW): number {
    if (lastIndex + 1 < NEW_LISTING_SESSIONS) return NEW_LISTING_MARKUP;
    return markupFromGaps(gapsFromBars(bars, lastIndex, window), { min: STOCK_MARKUP_MIN, max: STOCK_MARKUP_MAX });
}

/** R26/R28: a stock order card's limit in cents (IBKR, by amount), or null without a fresh reference close. The
 *  stock card and the decision chart both call this, so the chart's line is the card's number. */
export function stockOrderLimit(amountCents: number, reference: { closeCents: number; markup: number; stale: boolean } | null): number | null {
    if (!reference || reference.stale) return null;
    const o = orderFor(amountCents, reference.closeCents, 'amt', reference.markup);
    return o.ok ? o.L : null;
}

export type SessionAdjustment = { day: string; split: number; dividend: number };

/** Raw previous close, expressed per new share, less the current distribution.
 * Computed in exact decimal: 49.01 - 0.505 is 48.505 and must round to a
 * 48.51 reference, but binary subtraction lands just below the half cent
 * and loses a cent of limit (C-23). A non-terminating split (e.g. 3-for-1)
 * is rounded half-up at 12 decimal places, far below a cent; it can never
 * sit exactly on a half-cent boundary, which always terminates.
 * L6-S3: the returned Number is still a binary approximation of that exact
 * decimal (48.505 has no exact double). Convert to cents only through
 * productCents(1, price), which re-reads the decimal text; Math.round(price
 * * 100) or floor(price * (1 + mk) * 100) reintroduces the lost cent. Every
 * current caller does this (reference, stock-store, shadow, fill-quality);
 * gapsFromBars only takes a ratio, where the approximation is ~1e-16. */
export function sessionReference(close: number, split = 1, dividend = 0): number {
    if (![close, split, dividend].every(Number.isFinite) || close <= 0 || split <= 0 || dividend < 0) return 0;
    if (split === 1 && dividend === 0) return close; // most bars: gapsFromBars calls this per bar
    const rational = (value: number): [bigint, bigint] => {
        const [mantissa, power] = value.toString().split('e');
        const [whole, fraction = ''] = mantissa.split('.');
        const digits = BigInt(whole + fraction);
        const exponent = Number(power ?? 0) - fraction.length;
        return exponent >= 0
            ? [digits * BigInt('1' + '0'.repeat(exponent)), BigInt(1)]
            : [digits, BigInt('1' + '0'.repeat(-exponent))];
    };
    const [closeNum, closeDen] = rational(close);
    const [splitNum, splitDen] = rational(split);
    const [divNum, divDen] = rational(dividend);
    // close / split - dividend, as one fraction
    let num = closeNum * splitDen * divDen - divNum * closeDen * splitNum;
    let den = closeDen * splitNum * divDen;
    if (num <= BigInt(0)) return 0;
    let a = num, b = den;
    while (b) { [a, b] = [b, a % b]; }
    num /= a; den /= a;
    let rest = den, twos = 0, fives = 0;
    while (rest % BigInt(2) === BigInt(0)) { rest /= BigInt(2); twos++; }
    while (rest % BigInt(5) === BigInt(0)) { rest /= BigInt(5); fives++; }
    let scaled: bigint, places: number;
    if (rest === BigInt(1)) {
        places = Math.max(twos, fives);
        scaled = num * BigInt(2) ** BigInt(places - twos) * BigInt(5) ** BigInt(places - fives);
    } else {
        places = 12;
        scaled = (BigInt(2) * num * BigInt(10) ** BigInt(places) + den) / (BigInt(2) * den);
    }
    const digits = scaled.toString().padStart(places + 1, '0');
    const text = places ? `${digits.slice(0, -places)}.${digits.slice(-places).replace(/0+$/, '')}` : digits;
    const price = Number(text.endsWith('.') ? text.slice(0, -1) : text);
    return Number.isFinite(price) && price > 0 ? price : 0;
}

/** Opening gaps from daily bars (oldest first), ending at bar `lastIndex`, newest `max` of them. A symbol with fewer
 *  bars than the window uses all it has (R55; under 20 gaps markupFromGaps falls back to 0.5%). */
export function gapsFromBars(bars: readonly { open: number; close: number; splitFactor?: number; divCash?: number }[], lastIndex = bars.length - 1, max = MARKUP_WINDOW): number[] {
    const gaps: number[] = [];
    for (let i = lastIndex; i >= 1 && gaps.length < max; i--) {
        // Raw daily bars. Compare the open in the previous close's share units.
        const prior = sessionReference(bars[i - 1].close, bars[i].splitFactor, bars[i].divCash);
        if (bars[i].open > 0 && prior > 0) gaps.push(bars[i].open / prior - 1);
    }
    return gaps;
}

export type PlannedBuy = { date: string; index: number; count: number; amount: number };

/** Monthly plan (§3.2): k = min(n, max(1, floor(M / cap))) buys so each can buy at least 1 share, the j-th on
 *  dates[floor(j × n / k)], each floor(M / k) and the last one the remainder. cap = 0 (no price yet) keeps all n. */
export function monthlyPlan(M: number, dates: readonly string[], cap: number): Record<string, PlannedBuy> {
    const n = dates.length;
    if (!n) return {};
    const k = M > 0 && cap > 0 ? Math.max(1, Math.min(n, Math.floor(M / cap))) : n;
    const base = Math.floor(M / k);
    const out: Record<string, PlannedBuy> = {};
    for (let j = 0; j < k; j++) {
        const date = dates[Math.floor((j * n) / k)];
        out[date] = { date, index: j + 1, count: k, amount: M > 0 ? (j === k - 1 ? M - base * (k - 1) : base) : 0 };
    }
    return out;
}

/** With a ledger: what this buy should spend = remaining cash ÷ remaining buys (the last one uses everything). */
export const amountFromCash = (cashCents: number, remainingBuys: number) =>
    remainingBuys <= 1 ? Math.max(0, cashCents) : Math.max(0, Math.floor(cashCents / remainingBuys));

/** "Buy QQQI 3 Shares Limit 50.35 Day", one line per order, for pasting. */
export function orderLine(symbol: string, o: Order, tif: 'Day' | 'GTC') {
    const qty = o.mode === 'amt' ? (o.amount / 100).toFixed(2) : o.mode === 'frac' ? (o.qh / 100).toFixed(2) : String(o.n);
    return `Buy ${symbol} ${qty} ${o.mode === 'amt' ? 'Dollars' : 'Shares'} Limit ${(o.L / 100).toFixed(2)} ${tif}`;
}
