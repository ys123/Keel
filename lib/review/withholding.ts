// R47: how much of each distribution was actually kept, from the ledger (requirements §10, "实际预扣优先"). Pure.
//
// For one symbol, each distribution's kept share k = (distribution + withholding the same day + its part of the year's
// adjustments) ÷ distribution. A year's adjustments are that symbol's withholding rows (NRA Tax Adj and the like) on
// days with no distribution, positive = refunded; they are split over that calendar year's distributions by amount.
// No outside source: no 19a-1 notice, no guess at what a distribution is. Only the money in the ledger.
//
// The ledger has the pay date; the bars carry divCash on the ex-date. Each payment goes to the latest ex-date (a bar
// with divCash > 0) on or before it, at most MAX_PAY_LAG trading sessions back; one that doesn't match is a warning.

export const MAX_PAY_LAG = 10;

export type WithholdingFlow = { date: string; amountCents: number; kind: 'distribution' | 'withholding' };

export type KeptPayment = {
    date: string;          // pay date
    grossCents: number;
    withheldCents: number; // same-day withholding, ≤ 0
    adjustCents: number;   // its share of the year's adjustments (+ refunded)
    keep: number;          // k
};

/** Each positive distribution with its kept share. Flows of one symbol. */
export function keptPayments(flows: readonly WithholdingFlow[]): KeptPayment[] {
    const byDate = new Map<string, { gross: number; withheld: number }>();
    for (const f of flows) {
        const row = byDate.get(f.date) ?? { gross: 0, withheld: 0 };
        if (f.kind === 'distribution') row.gross += f.amountCents; else row.withheld += f.amountCents;
        byDate.set(f.date, row);
    }
    const out: KeptPayment[] = [];
    const adjustByYear = new Map<string, number>();
    for (const [date, row] of byDate) {
        if (row.gross > 0) out.push({ date, grossCents: row.gross, withheldCents: row.withheld, adjustCents: 0, keep: 0 });
        else if (row.withheld !== 0) adjustByYear.set(date.slice(0, 4), (adjustByYear.get(date.slice(0, 4)) ?? 0) + row.withheld);
    }
    out.sort((a, b) => (a.date < b.date ? -1 : 1));
    for (const [year, adjust] of adjustByYear) {
        const inYear = out.filter((p) => p.date.startsWith(year));
        const total = inYear.reduce((s, p) => s + p.grossCents, 0);
        if (total > 0) for (const p of inYear) p.adjustCents = (adjust * p.grossCents) / total;
    }
    for (const p of out) p.keep = Math.min(1, Math.max(0, (p.grossCents + p.withheldCents + p.adjustCents) / p.grossCents));
    return out;
}

export type ExBar = { date: string; divCash: number };

export type KeepByExDate = { keep: Record<string, number>; matched: number; warnings: string[] };

/**
 * Each payment's k on its ex-date. `bars`: the symbol's daily bars (trading sessions), any order. Two payments on one
 * ex-date are combined, weighted by amount.
 */
export function keepByExDate(payments: readonly KeptPayment[], bars: readonly ExBar[]): KeepByExDate {
    const sessions = [...bars].sort((a, b) => (a.date < b.date ? -1 : 1));
    const acc = new Map<string, { kept: number; gross: number }>();
    const warnings: string[] = [];
    let matched = 0;
    for (const p of payments) {
        // the last session on or before the pay date, then back to the nearest ex-date
        let i = sessions.length - 1;
        while (i >= 0 && sessions[i].date > p.date) i--;
        let j = i;
        while (j >= 0 && !(sessions[j].divCash > 0)) j--;
        if (i < 0 || j < 0 || i - j > MAX_PAY_LAG) { warnings.push(p.date); continue; }
        const ex = sessions[j].date;
        const row = acc.get(ex) ?? { kept: 0, gross: 0 };
        row.kept += p.keep * p.grossCents;
        row.gross += p.grossCents;
        acc.set(ex, row);
        matched++;
    }
    const keep: Record<string, number> = {};
    for (const [ex, row] of acc) keep[ex] = row.kept / row.gross;
    return { keep, matched, warnings };
}

export type YearWithholding = { year: number; grossCents: number; withheldCents: number; rate: number | null };

/** Per calendar year, all symbols: distributions paid, withholding including the year's adjustments (as a positive
 *  amount withheld), and the share withheld. */
export function withholdingByYear(flows: readonly WithholdingFlow[]): YearWithholding[] {
    const years = new Map<number, { gross: number; withheld: number }>();
    for (const f of flows) {
        const y = Number(f.date.slice(0, 4));
        const row = years.get(y) ?? { gross: 0, withheld: 0 };
        if (f.kind === 'distribution') row.gross += f.amountCents; else row.withheld -= f.amountCents;
        years.set(y, row);
    }
    return [...years.entries()].sort((a, b) => a[0] - b[0])
        .map(([year, r]) => ({ year, grossCents: r.gross, withheldCents: r.withheld, rate: r.gross > 0 ? r.withheld / r.gross : null }));
}
