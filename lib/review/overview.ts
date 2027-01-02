import { lastSessionOnOrBefore, valueAt, type AnnualEntry, type AnnualReview, type CloseLookup } from './annual';
import { isWithholding, transferValue } from '@/lib/ledger/value';
import { cycleTotals, cycleTotalsByWindow, idleTotals } from './cycle';
import { qualityByCycle } from './fill-quality';
import type { CycleReview, FillQualityView } from './store';

export type Contribution = { kind: 'holding' | 'income' | 'fees' | 'adjustments'; symbol?: string; cents: number };
export type ReturnPeriod = {
    key: string;
    from: string;
    to: string;
    start: number | null;
    end: number | null;
    funding: number | null;
    profit: number | null;
    sources: Contribution[];
    xirr: number | null;
    income: number;
    fees: number;
    reinvested: number;
    flow: { date: string; cents: number }[];
};

/** Match the account valuation and XIRR boundaries, including cash after the last trading day of December.
 * The cash effect of a fill already includes fees. Split them out once, never add a distribution to NAV. */
export function returnPeriods(entries: readonly AnnualEntry[], review: AnnualReview, close: CloseLookup, closed: ReadonlySet<string>): ReturnPeriod[] {
    const rows = entries.filter(e => e.date <= review.valuationDate).sort((a, b) => a.date.localeCompare(b.date));
    if (!rows.length) return [];
    const holdings = new Map<string, AnnualEntry[]>();
    for (const row of rows) {
        if (row.kind !== 'fill' || !row.symbol) continue;
        const group = holdings.get(row.symbol) ?? [];
        group.push(row);
        holdings.set(row.symbol, group);
    }
    const periods = [...[...review.years].sort((a, b) => b.year - a.year).map(y => ({ key: String(y.year), xirr: y.xirr.all, year: y.year })),
        { key: 'all', xirr: review.sinceOpen.all?.xirr ?? null, year: null }];
    return periods.map(({ key, xirr, year }) => {
        const before = year === null ? null : lastSessionOnOrBefore(`${year - 1}-12-31`, closed);
        const to = year === null || review.valuationDate.startsWith(key) ? review.valuationDate : lastSessionOnOrBefore(`${year}-12-31`, closed);
        const from = before ? new Date(Date.parse(before) + 86400000).toISOString().slice(0, 10) : rows[0].date;
        const start = before ? valueAt(rows, before, close) : 0;
        const end = valueAt(rows, to, close);
        const flow: ReturnPeriod['flow'] = [];
        let missing = false, income = 0, adjustments = 0, fees = 0, reinvested = 0;
        const extras = new Map<string, number>();
        for (const e of rows) {
            if (e.date < from || e.date > to) continue;
            const external = e.kind === 'cash_flow' && e.type === 'deposit' ? e.amountCents : transferValue(e);
            if (external === null) missing = true;
            else if (external) flow.push({ date: e.date, cents: external });
            if (e.kind === 'fill' && e.symbol) {
                const fee = Math.abs(e.feesCents ?? 0);
                fees += fee;
                extras.set(e.symbol, (extras.get(e.symbol) ?? 0) + fee - (external ?? 0));
                if (e.reinvestment && (e.qty ?? 0) > 0 && e.amountCents < 0) reinvested -= e.amountCents;
            } else if (!external) {
                if (e.type === 'distribution' || isWithholding(e.action ?? '')) income += e.amountCents;
                else adjustments += e.amountCents;
            }
        }
        const funding = missing ? null : flow.reduce((s, r) => s + r.cents, 0);
        const profit = end === null || start === null || funding === null ? null : end - start - funding;
        const sources: Contribution[] = [];
        if (profit !== null) {
            for (const [symbol, fills] of holdings) {
                const initial = before ? valueAt(fills, before, close) : 0;
                const last = valueAt(fills, to, close);
                if (initial === null || last === null) continue;
                const cents = last - initial + (extras.get(symbol) ?? 0);
                if (cents) sources.push({ kind: 'holding', symbol, cents });
            }
            if (income) sources.push({ kind: 'income', cents: income });
            if (fees) sources.push({ kind: 'fees', cents: -fees });
            if (adjustments) sources.push({ kind: 'adjustments', cents: adjustments });
            sources.sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents));
        }
        return { key, from, to, start, end, funding, profit, xirr, sources, income, fees, reinvested, flow };
    });
}

/** Fees over the finished cycle rows only: the totals row is labelled with the finished-cycle count, so its fee
 *  cell must cover the same rows as its timing/split cells, not running or incomplete cycles (B-15). */
export const doneFeesCents = (rows: CycleReview['rows']) =>
    rows.filter(r => r.status === 'done' && r.timingUsd !== null && r.splitVsLumpUsd !== null)
        .reduce((s, r) => s + r.feesCents, 0);

export function scopeCycles(review: CycleReview | null, account?: string): CycleReview | null {
    if (!review) return review;
    const rows = account ? review.rows.filter(r => r.account === account) : review.rows;
    const idle = account ? review.idle.filter(r => r.account === account) : review.idle;
    return { ...review, rows, totals: cycleTotals(rows),
        byWindow: cycleTotalsByWindow(rows),
        idle, idleTotals: idleTotals(idle),
        touch21: rows.some(r => r.symbol === review.touch21?.symbol) ? review.touch21 : null };
}

/** The cycle table's totals row, one scope throughout (B-15): idle averages cover only the (cycle, account)
 *  pairs that have a finished cycle row in the table — a no-buy cycle's idle row or another account's idle
 *  (imported later, no finished cycle here) cannot move the totals. Protocol/overview idle totals are untouched. */
export function cycleTableTotals(rows: CycleReview['rows'], idle: CycleReview['idle']) {
    // Same finished-row scope as doneFeesCents (L6-14): a done row without timing/split is out of both.
    const done = new Set(rows.filter(r => r.status === 'done' && r.timingUsd !== null && r.splitVsLumpUsd !== null)
        .map(r => `${r.key}:${r.account}`));
    const scoped = idle.filter(i => i.status === 'done' && done.has(`${i.key}:${i.account}`));
    return { feesCents: doneFeesCents(rows), idle: idleTotals(scoped) };
}

export function scopeQuality(view: FillQualityView | null, account?: string): FillQualityView | null {
    if (!view || !account) return view;
    const rows = view.rows.filter(r => r.account === account);
    const plan = account === view.planAccount;
    const missed = plan ? view.missed : [];
    const plannedDates = plan ? view.plannedDates ?? [] : [];
    const windows = plan ? view.windows ?? [] : [];
    return { ...view, rows, missed, plannedDates, windows,
        ...qualityByCycle(rows, missed, plannedDates, d => view.cycleOf[d] ?? d.slice(0, 7), windows) };
}

export function receiptKey(account: string, date: string, symbol: string) {
    return [account, date, symbol].join(':');
}

export function pendingWeeks(quality: FillQualityView | null) {
    return quality?.missed.filter(m => !quality.checked?.includes(m.date)) ?? [];
}

export function unresolvedCost(quality: FillQualityView | null) {
    // B-4: a partly settled missed buy is unresolved even though its settled portion has a cost.
    return !quality || quality.missed.some(m => m.status !== 'done' || m.costCents == null || !quality.checked?.includes(m.date));
}

/** Why the limit rule's net effect is not shown yet (D3): 'no-fills' only when truly nothing has been counted;
 *  counted fills with an unresolved missed buy are 'deferred' with their counts, never "no buy fills yet". */
export function limitNetPendingReason(quality: FillQualityView | null):
    { kind: 'no-fills' | 'deferred' | 'ready'; counted: number; pending: number; unchecked: number } {
    const counted = quality?.total.counted ?? 0;
    const pending = quality?.missed.filter(m => m.status !== 'done').length ?? 0;
    const unchecked = quality ? pendingWeeks(quality).length : 0;
    if (quality && counted > 0 && !unresolvedCost(quality)) return { kind: 'ready', counted, pending, unchecked };
    if (!quality || (counted === 0 && !(quality.missed.length))) return { kind: 'no-fills', counted, pending, unchecked };
    return { kind: 'deferred', counted, pending, unchecked };
}
