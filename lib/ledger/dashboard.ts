// /ledger dashboard (backlog 2026-12-16 item 2, mockup v3 2026-12-17: "show it as pictures as far as possible").
// Pure: the page reads entries, stored closes, reconciliations and fill quality, and this file turns them into the
// numbers each picture draws. Money stays in integer cents. Nothing here fetches.
//
//   history      account value (cash + Σ shares × that day's close, the last close carried over a missing day; before a
//                symbol's first stored close, its last fill price) and
//                money put in (net deposits so far) on every trading day from the first entry; feeds "value vs
//                money in", the 30-day line on each card and "this month".
//   thisMonth    value change since the last close before this month, minus money put in this month.
//   flows        the last 6 months: deposits (net, up) and buys (down; sells count back up) per month.
//   dividends    the last 6 months: distributions after withholding, as booked, per month.
//   reconcile    the last 6 months: per month the latest reconciliation, ok / differs / none.
//   quality      the last 6 months of buys: within the recomputed limit (stocks, ETFs), mean fill vs that day's open,
//                and what buying under the open saved (the /performance numbers, filtered).

import { isWithholding, ledgerDay, transferValue, type ValueEntry } from '@/lib/ledger/value';
import { productCents, roundQty } from '@/lib/ledger/money';

export type Close = { date: string; close: number };
export type HistoryPoint = { date: string; valueCents: number; investedCents: number };

const byEffective = (a: ValueEntry, b: ValueEntry) => ledgerDay(a).localeCompare(ledgerDay(b)) || a.postedDate.localeCompare(b.postedDate);

/** Account value and money put in on each date of `dates` (sorted, oldest first) from the first entry on. */
export function valueHistory(entries: readonly ValueEntry[], closes: Readonly<Record<string, readonly Close[]>>, dates: readonly string[]): HistoryPoint[] {
    const sorted = [...entries].sort(byEffective);
    if (!sorted.length) return [];
    // Keep the zero balance visible between the first effective and posting dates.
    const first = entries.reduce((d, e) => e.effectiveDate < d ? e.effectiveDate : d, sorted[0].effectiveDate);
    const qty = new Map<string, number>();
    const last = new Map<string, number>();
    const cursor = new Map<string, number>();
    const fillPx = new Map<string, number>();
    let cash = 0;
    let invested = 0;
    let i = 0;
    const out: HistoryPoint[] = [];
    for (const date of dates) {
        if (date < first) continue;
        for (; i < sorted.length && ledgerDay(sorted[i]) <= date; i++) {
            const e = sorted[i];
            cash += e.amountCents;
            const s = (e.symbol ?? '').toUpperCase();
            if (e.kind === 'fill' && s && e.qty) {
                // A missing opening lot is flagged by the ledger. Never
                // keep the sale proceeds while discarding its share debit.
                qty.set(s, (qty.get(s) ?? 0) + e.qty);
                // until the symbol has a stored close, its own fill price stands in (a buy is not a fall in value)
                const transferred = transferValue(e) ?? 0;
                invested += transferred;
                const px = Math.abs((e.amountCents || transferred) / e.qty) / 100;
                if (px > 0 && !last.has(s)) fillPx.set(s, px);
            } else if (e.kind === 'cash_flow' && e.type === 'deposit') invested += e.amountCents;
        }
        let value = cash;
        for (const [s, raw] of qty) {
            const q = roundQty(raw);
            if (!q) continue;
            const list = closes[s] ?? [];
            let k = cursor.get(s) ?? 0;
            while (k < list.length && list[k].date <= date) last.set(s, list[k++].close);
            cursor.set(s, k);
            const px = last.get(s) ?? fillPx.get(s);
            if (px !== undefined) value += productCents(q, px);
        }
        out.push({ date, valueCents: value, investedCents: invested });
    }
    return out;
}

/** The union of the dates the closes have, oldest first (the trading days the history is drawn on). */
export const tradingDates = (closes: Readonly<Record<string, readonly Close[]>>): string[] =>
    [...new Set(Object.values(closes).flatMap((l) => l.map((c) => c.date)))].sort();

/** Several Portfolios' histories added up on the dates they all share from the earliest start. */
export function sumHistories(list: readonly HistoryPoint[][]): HistoryPoint[] {
    const dates = [...new Set(list.flatMap((h) => h.map((p) => p.date)))].sort();
    const idx = list.map(() => -1);
    return dates.map((date) => {
        let valueCents = 0;
        let investedCents = 0;
        list.forEach((h, n) => {
            while (idx[n] + 1 < h.length && h[idx[n] + 1].date <= date) idx[n]++;
            const p = h[idx[n]];
            if (p) { valueCents += p.valueCents; investedCents += p.investedCents; }
        });
        return { date, valueCents, investedCents };
    });
}

/** Value change this month net of money put in this month; null without a point before and in the month. */
export function thisMonth(history: readonly HistoryPoint[], today: string): number | null {
    const month = today.slice(0, 7);
    const last = history.at(-1);
    if (!last || last.date.slice(0, 7) !== month) return null;
    const before = [...history].reverse().find((p) => p.date.slice(0, 7) < month);
    const base = before ?? { valueCents: 0, investedCents: 0 };
    return last.valueCents - base.valueCents - (last.investedCents - base.investedCents);
}

/** The last `n` months ending with `today`'s, oldest first, as YYYY-MM. */
export function lastMonths(today: string, n = 6): string[] {
    const [y, m] = today.split('-').map(Number);
    return Array.from({ length: n }, (_, k) => new Date(Date.UTC(y, m - n + k, 1)).toISOString().slice(0, 7));
}

export type FlowMonth = { month: string; depositCents: number; buyCents: number };

/** Deposits (net, ≥ 0 up) and buys (net of sells, shown down) per month. */
export function flowsByMonth(entries: readonly ValueEntry[], months: readonly string[]): FlowMonth[] {
    const map = new Map(months.map((m) => [m, { month: m, depositCents: 0, buyCents: 0 }]));
    for (const e of entries) {
        const row = map.get(ledgerDay(e).slice(0, 7));
        if (!row) continue;
        if (e.kind === 'cash_flow' && e.type === 'deposit') row.depositCents += e.amountCents;
        else if (e.kind === 'fill') row.buyCents += -e.amountCents;
    }
    return months.map((m) => map.get(m)!);
}

export type DividendMonth = { month: string; netCents: number };

/** Distributions after withholding per month, as booked (a refund of withholding counts back). */
export function dividendsByMonth(entries: readonly ValueEntry[], months: readonly string[]): DividendMonth[] {
    const map = new Map(months.map((m) => [m, 0]));
    for (const e of entries) {
        const m = ledgerDay(e).slice(0, 7);
        if (!map.has(m) || e.kind !== 'cash_flow') continue;
        if (e.type === 'distribution' || (e.symbol && isWithholding(e.action))) map.set(m, map.get(m)! + e.amountCents);
    }
    return months.map((m) => ({ month: m, netCents: map.get(m)! }));
}

export type ReconcileCell = { month: string; state: 'ok' | 'bad' | 'none' };

/** Per month the latest reconciliation: shares and cash agree exactly, or not, or none that month. */
export function reconcileCells(history: readonly { asOf: string; sharesOk: boolean; cashDiffCents: number; ok?: boolean }[], months: readonly string[]): ReconcileCell[] {
    return months.map((month) => {
        const latest = history.filter((h) => h.asOf.slice(0, 7) === month).sort((a, b) => b.asOf.localeCompare(a.asOf))[0];
        return { month, state: !latest ? 'none' : latest.ok !== false && latest.sharesOk && latest.cashDiffCents === 0 ? 'ok' : 'bad' };
    });
}

export type QualityInput = { account: string; symbol: string; date: string; withinLimit: boolean | null; vsOpenPct: number | null; savingsCents: number | null };
export type QualitySummary = {
    stock: { within: number; counted: number };
    etf: { within: number; counted: number };
    vsOpenPct: number | null;   // mean of fill vs open, percent (negative: under the open)
    savingsCents: number;
};

/** Buys since `from`: within the recomputed limit, by kind; mean vs open; savings. */
export function qualitySummary(rows: readonly QualityInput[], from: string, isStock: (symbol: string) => boolean): QualitySummary {
    const recent = rows.filter((r) => r.date >= from);
    const count = (stock: boolean) => {
        const list = recent.filter((r) => isStock(r.symbol) === stock && r.withinLimit !== null);
        return { within: list.filter((r) => r.withinLimit).length, counted: list.length };
    };
    const vs = recent.map((r) => r.vsOpenPct).filter((x): x is number => x !== null && Number.isFinite(x));
    return {
        stock: count(true),
        etf: count(false),
        vsOpenPct: vs.length ? vs.reduce((s, x) => s + x, 0) / vs.length : null,
        savingsCents: recent.reduce((s, r) => s + (r.savingsCents ?? 0), 0),
    };
}

/** A line squeezed to at most `n` points (keeps the first and last), for small pictures. */
export function thin<T>(points: readonly T[], n: number): T[] {
    if (points.length <= n) return [...points];
    const step = (points.length - 1) / (n - 1);
    return Array.from({ length: n }, (_, k) => points[Math.round(k * step)]);
}
