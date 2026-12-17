// R57: the facts to look at before an ETF joins the basket. Pure: lib/etf-check-store.ts reads the bars, the holdings and
// the withholding rate and hands them in. Facts only: no score, no rating, no "buy" or "don't"; it never blocks a save,
// and the cooling-off period is unchanged.
//
//   overlap      Σ min(w_new, w_basket) over the holdings both list (Alpha Vantage ETF_PROFILE weights, percent), one
//                number per ETF already in the basket, and the 10 holdings with the largest common weight.
//   drawdown     on the after-tax total return line (R27 + R47: distributions reinvested after the withholding rate),
//                the deepest fall from a high and the longest stretch from a high back to it (calendar days; still
//                under water at the end counts up to the last bar). Last year and all history; the same window of the
//                basket's reference ETF (QQQI when it is in the basket) as one more row. Under 3 years is flagged.
//   distributions the last 24 months of divCash: months with a payment, smallest / largest / median payment, the
//                coefficient of variation (sample sd ÷ mean), the last 12 months' sum against the 12 before, and the
//                frequency (monthly, quarterly or other) from the count in the last 12 months.
//   cost, size   expense ratio and net assets from ETF_PROFILE, when it has them.

import { addDays } from '@/lib/nyse-calendar';
import { buildSeries, type SeriesBar } from '@/lib/chart/series';

export type Weights = { key: string; symbol: string | null; name: string; weight: number }[];

export type OverlapRow = { symbol: string; overlapPct: number | null };
export type CommonHolding = { key: string; symbol: string | null; name: string; newWeight: number; basketWeight: number; common: number; with: string };

const keyOf = (h: { symbol: string | null; name: string }) => (h.symbol ? h.symbol.toUpperCase() : h.name.trim().toUpperCase());

/** Holdings as weights (percent) keyed by symbol, else name. */
export function weightsOf(holdings: readonly { symbol: string | null; name: string; weight: number }[]): Weights {
    const map = new Map<string, Weights[number]>();
    for (const h of holdings) {
        if (!(h.weight > 0)) continue;
        const key = keyOf(h);
        const prev = map.get(key);
        if (prev) prev.weight += h.weight;
        else map.set(key, { key, symbol: h.symbol, name: h.name, weight: h.weight });
    }
    return [...map.values()];
}

/** Σ min(a, b) over common holdings, percent. */
export function overlapPct(a: Weights, b: Weights): number {
    const bw = new Map(b.map((h) => [h.key, h.weight]));
    return a.reduce((s, h) => s + Math.min(h.weight, bw.get(h.key) ?? 0), 0);
}

/** The holdings the new ETF shares with any basket ETF, largest common weight first, at most `n`. */
export function commonHoldings(fresh: Weights, basket: Readonly<Record<string, Weights>>, n = 10): CommonHolding[] {
    const out: CommonHolding[] = [];
    for (const h of fresh) {
        let best: CommonHolding | null = null;
        for (const [etf, ws] of Object.entries(basket)) {
            const other = ws.find((x) => x.key === h.key);
            if (!other) continue;
            const common = Math.min(h.weight, other.weight);
            if (!best || common > best.common) best = { key: h.key, symbol: h.symbol, name: h.name, newWeight: h.weight, basketWeight: other.weight, common, with: etf };
        }
        if (best) out.push(best);
    }
    return out.sort((a, b) => b.common - a.common || a.key.localeCompare(b.key)).slice(0, n);
}

export type Drawdown = {
    from: string;
    to: string;
    years: number;
    maxDrawdownPct: number;          // ≤ 0, percent
    peak: string | null;             // the high before the deepest fall
    trough: string | null;
    longestDays: number;             // longest high-to-recovery stretch, calendar days
    longestFrom: string | null;
    longestRecovered: boolean;       // false: still under that high at the last bar
};

/** Deepest fall and longest time under water of a value line (oldest first). */
export function drawdownOf(points: readonly { date: string; value: number }[]): Drawdown | null {
    const pts = points.filter((p) => p.value > 0);
    if (pts.length < 2) return null;
    let peak = pts[0];
    let maxDd = 0;
    let ddPeak: string | null = null;
    let ddTrough: string | null = null;
    let longest = 0;
    let longestFrom: string | null = null;
    let longestRecovered = true;
    const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
    let under = false; // below the current high since it was set
    for (const p of pts) {
        if (p.value >= peak.value) {
            // back at (or over) the high: the stretch under water since the high ends here
            const d = days(peak.date, p.date);
            if (under && d > longest) { longest = d; longestFrom = peak.date; longestRecovered = true; }
            peak = p;
            under = false;
            continue;
        }
        under = true;
        const dd = p.value / peak.value - 1;
        if (dd < maxDd) { maxDd = dd; ddPeak = peak.date; ddTrough = p.date; }
    }
    const last = pts.at(-1)!;
    if (last.value < peak.value) {
        const d = days(peak.date, last.date);
        if (d > longest) { longest = d; longestFrom = peak.date; longestRecovered = false; }
    }
    return {
        from: pts[0].date, to: last.date, years: days(pts[0].date, last.date) / 365.25,
        maxDrawdownPct: maxDd * 100, peak: ddPeak, trough: ddTrough, longestDays: longest, longestFrom, longestRecovered,
    };
}

/** After-tax total return line of a symbol's bars (R27, R47 with the setting's rate). */
export const afterTaxLine = (bars: readonly SeriesBar[], withholding: number) =>
    buildSeries(bars, withholding).map((p) => ({ date: p.date, value: p.trPost }));

export type DrawdownRows = { lastYear: Drawdown | null; all: Drawdown | null; short: boolean };

/** Last year and all history; `from` cuts the line first (the reference ETF uses the new ETF's window). */
export function drawdownRows(line: readonly { date: string; value: number }[], from?: string | null): DrawdownRows {
    const win = from ? line.filter((p) => p.date >= from) : [...line];
    const last = win.at(-1)?.date;
    const all = drawdownOf(win);
    return {
        lastYear: last ? drawdownOf(win.filter((p) => p.date >= addDays(last, -365))) : null,
        all,
        short: !all || all.years < 3,
    };
}

export type Distributions = {
    months: number;               // months in the window (24)
    paidMonths: number;
    payments: number;
    min: number | null;           // per share, dollars
    max: number | null;
    median: number | null;
    cv: number | null;            // sample sd ÷ mean of the payments
    last12: number;
    prev12: number;
    yoyPct: number | null;        // (last12 − prev12) ÷ prev12, percent
    frequency: 'monthly' | 'quarterly' | 'other' | 'none';
};

const monthOf = (d: string) => d.slice(0, 7);

/** The last 24 months of distributions ending with `asOf`'s month (divCash on ex-dates, per share as paid). */
export function distributionsOf(bars: readonly { date: string; divCash: number }[], asOf: string): Distributions {
    const [y, m] = asOf.split('-').map(Number);
    const months: string[] = [];
    for (let k = 23; k >= 0; k--) {
        const t = new Date(Date.UTC(y, m - 1 - k, 1));
        months.push(t.toISOString().slice(0, 7));
    }
    const first = months[0];
    const paid = bars.filter((b) => b.divCash > 0 && monthOf(b.date) >= first && monthOf(b.date) <= months[23]);
    const amounts = paid.map((b) => b.divCash);
    const sorted = [...amounts].sort((a, b) => a - b);
    const mean = amounts.length ? amounts.reduce((s, x) => s + x, 0) / amounts.length : null;
    const sd = amounts.length > 1 && mean !== null ? Math.sqrt(amounts.reduce((s, x) => s + (x - mean) ** 2, 0) / (amounts.length - 1)) : null;
    const median = sorted.length ? (sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : null;
    const recent = new Set(months.slice(12));
    const last12 = paid.filter((b) => recent.has(monthOf(b.date))).reduce((s, b) => s + b.divCash, 0);
    const prev12 = paid.filter((b) => !recent.has(monthOf(b.date))).reduce((s, b) => s + b.divCash, 0);
    const count12 = paid.filter((b) => recent.has(monthOf(b.date))).length;
    return {
        months: 24,
        paidMonths: new Set(paid.map((b) => monthOf(b.date))).size,
        payments: paid.length,
        min: sorted[0] ?? null,
        max: sorted.at(-1) ?? null,
        median,
        cv: sd !== null && mean ? sd / mean : null,
        last12,
        prev12,
        yoyPct: prev12 > 0 ? ((last12 - prev12) / prev12) * 100 : null,
        frequency: count12 === 0 ? 'none' : count12 >= 10 ? 'monthly' : count12 >= 3 && count12 <= 5 ? 'quarterly' : 'other',
    };
}

export type EtfPreCheck = {
    symbol: string;
    asOf: string | null;               // the newest bar
    withholding: number;
    reference: string | null;          // the basket ETF the drawdown is compared with
    overlap: OverlapRow[] | null;      // null: no holdings data for the new ETF
    common: CommonHolding[];
    drawdown: DrawdownRows | null;     // null: no bars
    referenceDrawdown: DrawdownRows | null;
    distributions: Distributions | null;
    expenseRatio: number | null;       // percent
    netAssets: number | null;          // dollars
    /** Backlog 2026-12-16 (pictures): the fall from the running high of both lines on the same days, percent ≤ 0,
     *  at most 260 points. Missing on a check saved before batch 12. */
    underwater?: UnderwaterPoint[];
    /** the 24 months of distributions per share, oldest first. Missing on a check saved before batch 12. */
    distMonths?: { month: string; amount: number }[];
};

export type UnderwaterPoint = { date: string; dd: number; ref: number | null };

/** Fall from the running high of a value line, percent (0 at a new high). */
export function underwaterOf(points: readonly { date: string; value: number }[]): { date: string; dd: number }[] {
    let peak = 0;
    return points.filter((p) => p.value > 0).map((p) => {
        peak = Math.max(peak, p.value);
        return { date: p.date, dd: (p.value / peak - 1) * 100 };
    });
}

/** The new ETF's under-water line with the reference's on the same days (from the new ETF's first day), thinned. */
export function underwaterRows(line: readonly { date: string; value: number }[], ref: readonly { date: string; value: number }[] | null, max = 260): UnderwaterPoint[] {
    const own = underwaterOf(line);
    if (!own.length) return [];
    const refDd = ref ? new Map(underwaterOf(ref.filter((p) => p.date >= own[0].date)).map((p) => [p.date, p.dd])) : null;
    const rows = own.map((p) => ({ date: p.date, dd: p.dd, ref: refDd?.get(p.date) ?? null }));
    if (rows.length <= max) return rows;
    // keep each step's deepest point so a short sharp fall is not thinned away
    const step = rows.length / max;
    const out: UnderwaterPoint[] = [];
    for (let k = 0; k < max; k++) {
        const chunk = rows.slice(Math.floor(k * step), Math.floor((k + 1) * step));
        if (!chunk.length) continue;
        out.push(chunk.reduce((a, b) => (b.dd < a.dd ? b : a)));
    }
    if (out.at(-1)!.date !== rows.at(-1)!.date) out.push(rows.at(-1)!);
    return out;
}

/** Distributions per share in each of the 24 months ending with `asOf`'s month. */
export function distributionMonths(bars: readonly { date: string; divCash: number }[], asOf: string): { month: string; amount: number }[] {
    const [y, m] = asOf.split('-').map(Number);
    const months = Array.from({ length: 24 }, (_, k) => new Date(Date.UTC(y, m - 24 + k, 1)).toISOString().slice(0, 7));
    const sum = new Map(months.map((x) => [x, 0]));
    for (const b of bars) {
        const k = b.date.slice(0, 7);
        if (b.divCash > 0 && sum.has(k)) sum.set(k, sum.get(k)! + b.divCash);
    }
    return months.map((month) => ({ month, amount: Math.round(sum.get(month)! * 1e6) / 1e6 }));
}

export type PreCheckInput = {
    symbol: string;
    bars: readonly SeriesBar[];
    withholding: number;
    holdings: Weights | null;
    basket: Readonly<Record<string, Weights | null>>;   // basket ETF → its holdings (null: none)
    reference: { symbol: string; bars: readonly SeriesBar[] } | null;
    expenseRatio: number | null;
    netAssets: number | null;
};

export function etfPreCheck(input: PreCheckInput): EtfPreCheck {
    const line = afterTaxLine(input.bars, input.withholding);
    const asOf = line.at(-1)?.date ?? null;
    const refLine = input.reference ? afterTaxLine(input.reference.bars, input.withholding) : null;
    const known = Object.fromEntries(Object.entries(input.basket).filter((e): e is [string, Weights] => !!e[1]?.length));
    return {
        symbol: input.symbol,
        asOf,
        withholding: input.withholding,
        reference: input.reference?.symbol ?? null,
        overlap: input.holdings?.length
            ? Object.entries(input.basket).map(([symbol, w]) => ({ symbol, overlapPct: w?.length ? overlapPct(input.holdings!, w) : null }))
            : null,
        common: input.holdings?.length ? commonHoldings(input.holdings, known) : [],
        drawdown: line.length > 1 ? drawdownRows(line) : null,
        referenceDrawdown: refLine && line.length > 1 ? drawdownRows(refLine, line[0].date) : null,
        distributions: asOf ? distributionsOf(input.bars, asOf) : null,
        expenseRatio: input.expenseRatio,
        netAssets: input.netAssets,
        underwater: line.length > 1 ? underwaterRows(line, refLine) : [],
        distMonths: asOf ? distributionMonths(input.bars, asOf) : [],
    };
}
