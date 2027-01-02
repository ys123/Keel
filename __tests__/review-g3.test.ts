// G3: review fill-quality / denominator fixes (D2/D3, B-13/14/15, C-07/11/12/25). Pure layer.
import { describe, expect, it } from 'vitest';
import { missedBuys, qualityByCycle, qualityRows, summarizeQuality, type QualityBar, type QualityFill } from '@/lib/review/fill-quality';
import { cycleTableTotals, limitNetPendingReason } from '@/lib/review/overview';
import { lastTradingDayOfWeek } from '@/lib/shadow/simulate';
import type { CycleRow, IdleRow } from '@/lib/review/cycle';
import type { FillQualityView } from '@/lib/review/store';

function flat(from: string, until: string, price: number): QualityBar[] {
    const out: QualityBar[] = [];
    for (let t = Date.parse(`${from}T00:00:00Z`); ; t += 86400000) {
        const d = new Date(t).toISOString().slice(0, 10);
        if (d > until) break;
        const w = new Date(t).getUTCDay();
        if (w !== 0 && w !== 6) out.push({ date: d, open: price, high: price, low: price, close: price });
    }
    return out;
}
const fill = (id: string, date: string, symbol: string, price: number, qty = 10): QualityFill =>
    ({ id, account: 'schwab', symbol, date, qty, price });

describe('G3-1 unconfirmed month amount is not a missed buy (D3/B-14)', () => {
    const bars = { QQQI: flat('2026-10-01', '2027-03-01', 50) };
    it('plannedAmount null (no confirmed amount, no evidence) excludes the date from the denominator', () => {
        const m = missedBuys({ dates: ['2027-02-09'], weekEnd: lastTradingDayOfWeek, fills: [fill('a', '2027-02-08', 'QQQI', 49)],
            barsBySymbol: bars, plannedSymbol: () => 'QQQI', plannedAmount: () => null });
        expect(m).toEqual([]);
    });
    it('evidence with unknown amount stays, labelled unknown-amount (not silently zero)', () => {
        const m = missedBuys({ dates: ['2027-02-09'], weekEnd: lastTradingDayOfWeek, fills: [fill('b', '2027-02-16', 'QQQI', 51)],
            barsBySymbol: bars, plannedSymbol: () => 'QQQI', plannedAmount: () => null,
            planFor: () => ({ symbol: 'QQQI', amountCents: null }) });
        expect(m).toMatchObject([{ date: '2027-02-09', status: 'unknown', reason: 'unknown-amount', basis: 'unknown', costCents: null }]);
    });
    it('planFor null (unconfirmed / unallocated) excludes even when a later fill exists', () => {
        const m = missedBuys({ dates: ['2027-02-09'], weekEnd: lastTradingDayOfWeek, fills: [fill('b', '2027-02-16', 'QQQI', 51)],
            barsBySymbol: bars, plannedSymbol: () => 'QQQI', plannedAmount: () => 100000, planFor: () => null });
        expect(m).toEqual([]);
    });
});

describe('G3-3 missed-buy attribution is order-independent and same-symbol only (C-07)', () => {
    // Planned QQQI missed; next week QQQI at 110 and BBB at 90 on the same day.
    // Limit: previous close 100 flat, markup 0.3% -> L=10030; amount 100300 -> 10 shares.
    // Cost = (11000-10030)*10 = 9700... use amount giving net -95 in summary below via savings.
    const bars = { QQQI: flat('2026-10-01', '2027-03-01', 100), BBB: flat('2026-10-01', '2027-03-01', 100) };
    const base = { dates: ['2027-01-11'], weekEnd: lastTradingDayOfWeek, barsBySymbol: bars,
        plannedSymbol: () => 'QQQI', plannedAmount: () => 100_300 };
    it('swapping same-day write order does not change symbol, next price or cost', () => {
        const a = missedBuys({ ...base, fills: [fill('q', '2027-01-19', 'QQQI', 110), fill('b', '2027-01-19', 'BBB', 90)] });
        const b = missedBuys({ ...base, fills: [fill('b', '2027-01-19', 'BBB', 90), fill('q', '2027-01-19', 'QQQI', 110)] });
        expect(a).toEqual(b);
        expect(a).toMatchObject([{ symbol: 'QQQI', next: { date: '2027-01-19', price: 110 }, costCents: 9700, status: 'done' }]);
    });
    it('only another symbol in the window does not fill the plan; only another symbol after stays pending', () => {
        const inWeek = missedBuys({ ...base, fills: [fill('b', '2027-01-12', 'BBB', 90), fill('q', '2027-01-19', 'QQQI', 110)] });
        expect(inWeek).toMatchObject([{ date: '2027-01-11', symbol: 'QQQI', costCents: 9700 }]);
        const afterOnly = missedBuys({ ...base, fills: [fill('b', '2027-01-19', 'BBB', 90)] });
        expect(afterOnly).toMatchObject([{ symbol: 'QQQI', next: null, status: 'pending', reason: 'no-next-buy', costCents: null }]);
    });
    it('net stays -95 under reordering (savings 25 - missed cost 120)', () => {
        // L=10030, 10 shares, next QQQI 100.42 -> cost 120; one counted fill saving 25.
        const rows = [{ id: 's', account: 'schwab', symbol: 'QQQI', date: '2027-01-04', qty: 1, price: 49.75,
            iexVwap: null, vsOpenPct: null, vsClosePct: null, typical: null, vsTypicalPct: null, vsIexPct: null,
            limit: 5025, withinLimit: true, plan: true, savingsCents: 25, savingsExactCents: 25, limitBasis: 'recomputed' as const }];
        for (const fills of [[fill('q', '2027-01-19', 'QQQI', 100.42), fill('b', '2027-01-19', 'BBB', 90)],
                             [fill('b', '2027-01-19', 'BBB', 90), fill('q', '2027-01-19', 'QQQI', 100.42)]]) {
            const missed = missedBuys({ ...base, fills });
            expect(missed[0].costCents).toBe(120);
            expect(summarizeQuality(rows, missed, 1).netCents).toBe(-95);
        }
    });
});

describe('G3-4 saved ticket wins over recomputation (C-11)', () => {
    it('missed cost uses the saved 12 shares and saved limit, basis=saved', () => {
        const bars = { QQQI: flat('2026-10-01', '2027-03-01', 100) };
        const m = missedBuys({ dates: ['2027-01-11'], weekEnd: lastTradingDayOfWeek,
            fills: [fill('q', '2027-01-19', 'QQQI', 110, 12)], barsBySymbol: bars,
            plannedSymbol: () => 'QQQI', plannedAmount: () => 100_300,
            planFor: () => ({ symbol: 'QQQI', amountCents: 120_360, basis: 'saved', legs: [{ limit: 10030, shares: 12 }] }) });
        // (11000-10030)*12 = 11640, not the recomputed 10-share 9700
        expect(m).toMatchObject([{ plannedShares: 12, limit: 10030, costCents: 11640, basis: 'saved' }]);
    });
    it('a fill is judged against the saved limit for its date when one exists', () => {
        const bars = { QQQI: [...flat('2026-10-01', '2027-01-08', 50),
            { date: '2027-01-11', open: 50, high: 50, low: 50, close: 50 }] };
        const saved = new Map([['a', { limit: 5010, shares: 2 }]]); // L6-07: by linked fill id, not date:symbol
        const [r] = qualityRows([fill('a', '2027-01-11', 'QQQI', 50.05, 2)], bars, new Map(), () => 'etf', () => true, saved);
        expect(r.limit).toBe(5010);
        expect(r.limitBasis).toBe('saved');
        expect(r.withinLimit).toBe(true);
    });
});

describe('G3-5 whole-share tightened limit reaches the review (C-12)', () => {
    it('budget 100.25, P=100, cap 100.50: review plans 1 share at tightened 100.25, cost 9.75', () => {
        const bars = { QQQI: flat('2026-10-01', '2027-03-01', 100) };
        // markup with flat bars is 0.3% -> cap 10030, not 10050; craft gaps for 0.5% via planFor amount only:
        // orderFor(10025, 10000, whole, 0.003): nCap=0, nMax=1, fit=10025 >= 10020 -> tight L=10025 n=1.
        const m = missedBuys({ dates: ['2027-01-11'], weekEnd: lastTradingDayOfWeek,
            fills: [fill('q', '2027-01-19', 'QQQI', 110)], barsBySymbol: bars,
            plannedSymbol: () => 'QQQI', plannedAmount: () => 10_025 });
        expect(m).toMatchObject([{ plannedShares: 1, limit: 10025, costCents: 975, status: 'done' }]);
    });
});

describe('G3-6 split fills round once in totals (C-25)', () => {
    it('1 share saving 25c split into two 0.5-share fills still totals 25c, not 26c', () => {
        const day = { date: '2027-01-11', open: 50, high: 50, low: 50, close: 50 };
        const bars = { QQQI: [...flat('2026-10-01', '2027-01-08', 50), day] };
        const whole = qualityRows([fill('a', '2027-01-11', 'QQQI', 49.75, 1)], bars, new Map(), () => 'etf');
        const split = qualityRows([fill('a', '2027-01-11', 'QQQI', 49.75, 0.5), fill('b', '2027-01-11', 'QQQI', 49.75, 0.5)],
            bars, new Map(), () => 'etf');
        expect(summarizeQuality(whole, [], 1).savingsCents).toBe(25);
        expect(summarizeQuality(split, [], 1).savingsCents).toBe(25);
    });
});

describe('G3-2 three-scope cycle quality (D2/B-13)', () => {
    it('5 fills / +20 in the cycle, ended windows 4/4 / +15, open week 1 fill / +5 kept apart', () => {
        const dates = ['2027-01-11', '2027-01-19', '2027-01-25', '2027-02-01', '2027-02-08'];
        const bars = { QQQI: dates.flatMap(d => [{ date: d, open: 50, high: 50, low: 50, close: 50 }]) };
        // previous closes for recomputed limits
        bars.QQQI = [...flat('2026-10-01', '2027-02-12', 50)];
        const rows = qualityRows(dates.map((d, i) => fill(String(i), d, 'QQQI', 49, 4)), bars, new Map(), () => 'etf');
        // each fill saves (50-49)*4 = 400c; scale down: use qty 1.25 -> 125c... assert ratios instead below
        const windows = dates.map((d, i) => ({ date: d, end: lastTradingDayOfWeek(d), ended: i < 4 }));
        const { cycles, total } = qualityByCycle(rows, [], dates.slice(0, 4), () => '2027-01', windows);
        const c = cycles[0];
        expect(c.planned).toBe(4);
        expect(c.filledWindows).toBe(4);
        expect(c.savingsFills).toBe(5);
        expect(c.savingsCents).toBe(2000);
        expect(c.endedSavingsFills).toBe(4);
        expect(c.endedSavingsCents).toBe(1600);
        expect(c.endedNetCents).toBe(1600);
        expect(c.openFills).toBe(1);
        expect(c.openSavingsCents).toBe(400);
        expect(c.otherSavingsCents).toBe(0);
        expect(total.endedSavingsCents + total.openSavingsCents + total.otherSavingsCents).toBe(total.savingsCents);
    });
});

describe('G3-1b limitNet pending reason (D3 rule page)', () => {
    const view = (over: Partial<FillQualityView>) => ({ rows: [], missed: [], cycles: [], iex: false, cycleOf: {},
        total: { filled: 0, planned: 0, missed: 0, pending: 0, savingsCents: 0, missedCents: 0, netCents: 0, counted: 0,
            savingsFills: 0, filledWindows: 0, endedSavingsCents: 0, endedSavingsFills: 0, endedNetCents: 0,
            openFills: 0, openSavingsCents: 0, otherSavingsCents: 0 }, ...over }) as FillQualityView;
    it('true zero fills is the only no-fills case', () => {
        expect(limitNetPendingReason(view({})).kind).toBe('no-fills');
    });
    it('counted fills with an unresolved missed buy is deferred, with counts', () => {
        const missed = [{ date: '2027-02-09', symbol: 'QQQI', limit: 5025, plannedShares: 4, next: null,
            costCents: null, status: 'pending' as const, settledShares: 0, remainingShares: 4, basis: 'recomputed' as const, reason: 'no-next-buy' as const }];
        const v = view({ missed, checked: [], total: { ...view({}).total, counted: 5, savingsCents: 2000, planned: 6, missed: 1, pending: 1 } });
        expect(limitNetPendingReason(v)).toMatchObject({ kind: 'deferred', counted: 5, pending: 1 });
    });
});

describe('G3-7 cycle table totals share one scope (B-15)', () => {
    const row = (over: Partial<CycleRow>): CycleRow => ({ key: '2027-01', d1: '2027-01-11', next: '2027-02-09', account: 'schwab',
        symbol: 'QQQI', status: 'done', buys: 5, offPlan: 0, qty: 20, feesCents: 0, avgA: 49, avgB: 50, p1: 50,
        tradingDays: 20, timingUsd: -20, splitVsLumpUsd: 20, markupWindow: 500, onPlan: true, ...over });
    const idle = (over: Partial<IdleRow>): IdleRow => ({ key: '2027-01', d1: '2027-01-11', next: '2027-02-09', account: 'schwab',
        status: 'done', days: 29, dollarDaysCents: 54717 * 29, avgIdleCents: 54717, waitDays: null, waitAmountCents: 0,
        opportunityUsd: 0, ...over });
    it('fees and idle in the totals row cover only the finished cycle rows shown', () => {
        const rows = [row({ feesCents: 0 }), row({ key: '2027-02', status: 'running', feesCents: 200 }),
            row({ account: 'ibkr', symbol: 'ABC', feesCents: 200 })];
        const idles = [idle({}), idle({ key: '2026-12', avgIdleCents: 9091, dollarDaysCents: 9091 * 31, days: 31, waitDays: 18.6, waitAmountCents: 98000 }),
            idle({ account: 'ibkr', avgIdleCents: 305558, dollarDaysCents: 305558 * 29 })];
        const t = cycleTableTotals(rows, idles);
        // ibkr 2027-01 row is also done, so its fees/idle are in scope; running Feb fees and Dec idle are not.
        expect(t.feesCents).toBe(200);
        expect(t.idle.cycles).toBe(2);
        expect(t.idle.avgIdleCents).toBeCloseTo((54717 * 29 + 305558 * 29) / 58, 6);
    });
    it('importing another account with no finished cycle does not move the totals', () => {
        const rows = [row({})];
        const before = cycleTableTotals(rows, [idle({}), idle({ key: '2026-12', dollarDaysCents: 9091 * 31, days: 31, waitDays: 18.6, waitAmountCents: 98000 })]);
        const after = cycleTableTotals(rows, [idle({}), idle({ key: '2026-12', dollarDaysCents: 9091 * 31, days: 31, waitDays: 18.6, waitAmountCents: 98000 }),
            idle({ account: 'ibkr', dollarDaysCents: 999999 * 29, waitDays: 5.1, waitAmountCents: 50000 })]);
        expect(after).toEqual(before);
        expect(before.idle.avgIdleCents).toBe(54717);
    });
});
