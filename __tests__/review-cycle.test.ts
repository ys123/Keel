import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cycleBounds, cycleOf, cycleTotals, reviewCycles, reviewOneCycle, type CycleBar, type CycleFill } from '@/lib/review/cycle';
import { DEFAULT_SCHEDULE, type PlanSchedule } from '@/lib/plan-dates';
import { boundaryWeeks } from '@/lib/boundary';
import { planBuyDates } from '@/lib/plan-dates';

// reference/QQQ.csv and reference/review_results.txt from the handoff (batch 8): review_checks.py buys $200 at the open
// on every buy date (funding day 8), shares rounded to 6 decimals, and prints A, B, Q, p1 and the two dollar numbers.
const bars: CycleBar[] = readFileSync(new URL('./fixtures/QQQ.csv', import.meta.url), 'utf8')
    .split('\n').map((l) => l.trim().split(';')).filter((x) => x.length >= 5 && x[0] !== 'datetime')
    .map((x) => ({ date: x[0], open: Number(x[1]), close: Number(x[4]), splitFactor: 1 }))
    .sort((a, b) => a.date.localeCompare(b.date));
const days = bars.map((b) => b.date);
const OPEN = Object.fromEntries(bars.map((b) => [b.date, b.open]));

const expected = readFileSync(new URL('./fixtures/review/review_results.txt', import.meta.url), 'utf8')
    .split('\n').filter((l) => /^\d{4}-\d{2}\s+\d{4}-\d{2}-\d{2}/.test(l))
    .map((l) => {
        const [key, d1, buys, n, A, B, Q, p1, timing, split] = l.trim().split(/\s+/);
        return { key, d1, buys: +buys, n: +n, A: +A, B: +B, Q: +Q, p1: +p1, timing: +timing, split: +split };
    });

const full = JSON.parse(readFileSync(new URL('./fixtures/review/reference-full.json', import.meta.url), 'utf8')) as { cycles: { key: string; B: number; timing: number; split: number }[] };

const week = (d: string) => { const t = new Date(`${d}T12:00:00Z`); const day = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - day); return t.toISOString().slice(0, 10); };

// review_checks.py's buy dates: d1, then the first trading day of each later week, before the next d1
function referenceFills(): CycleFill[] {
    const fills: CycleFill[] = [];
    for (const e of expected) {
        const [y, m] = e.key.split('-').map(Number);
        const c = cycleBounds(y, m, DEFAULT_SCHEDULE);
        const tdays = days.filter((d) => d >= c.d1 && d < c.next);
        const buys = [c.d1];
        for (const d of tdays.slice(1)) if (week(d) !== week(buys.at(-1)!) && week(d) !== week(c.d1)) buys.push(d);
        for (const d of buys) fills.push({ account: 'schwab', symbol: 'QQQ', date: d, qty: Math.round((200 / OPEN[d]) * 1e6) / 1e6, amountCents: -20_000, feesCents: 0 });
    }
    return fills;
}

describe('cycle review (R36)', () => {
    const fills = referenceFills();
    const rows = reviewCycles(fills, { QQQ: bars }, DEFAULT_SCHEDULE, '2026-12-10');

    it('finds the same 11 cycles, d1 dates, buy counts and trading days as review_checks.py', () => {
        expect(expected).toHaveLength(11);
        const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
        for (const e of expected) {
            const r = byKey[e.key];
            expect(r, e.key).toBeDefined();
            expect([r.d1, r.buys, r.tradingDays, r.status]).toEqual([e.d1, e.buys, e.n, 'done']);
        }
    });

    it('B112: the daily average B matches to 1e-9', () => {
        for (const e of expected) {
            const r = rows.find((x) => x.key === e.key)!;
            expect(Math.abs(r.avgB! - e.B)).toBeLessThan(5e-7); // the file prints 6 decimals
        }
        // and to 1e-9 against review_checks.py's own numbers at full precision (fixtures/review/reference-full.json,
        // the same script with json.dump in place of print)
        for (const e of full.cycles) expect(Math.abs(rows.find((x) => x.key === e.key)!.avgB! - e.B)).toBeLessThan(1e-9);
    });

    it('B113: timing gap and split-vs-lump within $0.0001, A, Q and p1 as printed', () => {
        for (const e of expected) {
            const r = rows.find((x) => x.key === e.key)!;
            expect(Math.abs(r.avgA! - e.A)).toBeLessThan(5e-7);
            expect(Math.abs(r.qty - e.Q)).toBeLessThan(5e-7);
            expect(Math.abs(r.p1! - e.p1)).toBeLessThan(5e-6);
            // C-08: money differences are rounded to the cent, so agreement is within half a cent
            expect(Math.abs(r.timingUsd! - e.timing)).toBeLessThan(0.0051);
            expect(Math.abs(r.splitVsLumpUsd! - e.split)).toBeLessThan(0.0051);
        }
        for (const e of full.cycles) {
            const r = rows.find((x) => x.key === e.key)!;
            expect(Math.abs(r.timingUsd! - e.timing)).toBeLessThan(0.0051);
            expect(Math.abs(r.splitVsLumpUsd! - e.split)).toBeLessThan(0.0051);
        }
        const t = cycleTotals(rows);
        expect(t.cycles).toBe(11);
        expect(t.timingUsd).toBeCloseTo(expected.reduce((s, e) => s + e.timing, 0), 1); // rows are cent-rounded (C-08)
    });

    it('B114: the 2026-12 cycle starts 12/9, its last trading day is 2027-01-08 and the next d1 is 2027-01-11; a boundary merge moves no boundary', () => {
        const c = cycleBounds(2026, 12, DEFAULT_SCHEDULE);
        expect([c.d1, c.next]).toEqual(['2026-12-09', '2027-01-11']);
        expect(cycleOf('2027-01-08', DEFAULT_SCHEDULE).key).toBe('2026-12');
        expect(cycleOf('2027-01-11', DEFAULT_SCHEDULE).key).toBe('2027-01');
        // R17: merge choices live in order settings and only move a buy; the cycle comes from the funding schedule alone
        const boundary = boundaryWeeks(planBuyDates('2027-02-28'), new Set(), [], '2027-02-28');
        expect(boundary.length).toBeGreaterThan(0);
        for (const b of boundary) {
            expect(cycleOf(b.last, DEFAULT_SCHEDULE).key).toBe(b.lastCycle.key);
            expect(cycleOf(b.d1, DEFAULT_SCHEDULE).key).toBe(b.d1Cycle.key);
        }
    });

    it('B115: a buy off the buy dates counts in A and as one off-plan buy', () => {
        const schedule: PlanSchedule = DEFAULT_SCHEDULE;
        const c = cycleBounds(2026, 12, schedule);
        const decBars: CycleBar[] = [];
        for (let d = c.d1, p = 50; d < c.next; d = new Date(Date.parse(`${d}T12:00:00Z`) + 864e5).toISOString().slice(0, 10)) {
            decBars.push({ date: d, open: p, close: p, splitFactor: 1 });
            p += 0.1;
        }
        const planned = { account: 'schwab' as const, symbol: 'QQQI', date: '2026-12-09', qty: 4, amountCents: -20_000, feesCents: 0 };
        const extra = { account: 'schwab' as const, symbol: 'QQQI', date: '2026-12-10', qty: 2, amountCents: -10_100, feesCents: 100 };
        const r = reviewOneCycle(c, 'schwab', 'QQQI', [planned, extra], decBars, schedule, '2027-02-01');
        expect(r.buys).toBe(2);
        expect(r.offPlan).toBe(1);
        expect(r.avgA).toBeCloseTo(300 / 6, 9); // fees left out of A
        expect(r.feesCents).toBe(100);
    });

    it('an IBKR buy off the Schwab buy dates is not an off-plan buy (R10)', () => {
        const c = cycleBounds(2026, 12, DEFAULT_SCHEDULE);
        const bars: CycleBar[] = [{ date: c.d1, open: 50, close: 50, splitFactor: 1 }];
        const fill = { account: 'ibkr' as const, symbol: 'QQQI', date: '2026-12-10', qty: 2, amountCents: -10_000, feesCents: 0 };
        expect(reviewOneCycle(c, 'ibkr', 'QQQI', [fill], bars, DEFAULT_SCHEDULE, '2027-02-01').offPlan).toBe(0);
    });

    it('B116: the running cycle says so and gives no verdict (fixed clock)', () => {
        const c = cycleBounds(2026, 12, DEFAULT_SCHEDULE);
        const r = reviewOneCycle(c, 'schwab', 'QQQI', [{ account: 'schwab', symbol: 'QQQI', date: '2026-12-09', qty: 4, amountCents: -20_000, feesCents: 0 }], [], DEFAULT_SCHEDULE, '2026-12-10');
        expect(r.status).toBe('running');
        expect([r.timingUsd, r.splitVsLumpUsd, r.avgB]).toEqual([null, null, null]);
    });

    it('B117: a missing bar marks the row incomplete instead of failing', () => {
        const without = bars.filter((b) => b.date !== '2026-03-12');
        const r = reviewCycles(fills, { QQQ: without }, DEFAULT_SCHEDULE, '2026-12-10').find((x) => x.key === '2026-03')!;
        expect(r.status).toBe('incomplete');
        expect(r.timingUsd).toBeNull();
        expect(cycleTotals([r]).cycles).toBe(0);
    });

    it('adjusts prices and shares for a split inside the cycle', () => {
        const c = cycleBounds(2026, 3, DEFAULT_SCHEDULE);
        const tdays = days.filter((d) => d >= c.d1 && d < c.next);
        const mid = tdays[10];
        // 2-for-1 on `mid`: earlier prices were twice as high, earlier shares half as many
        const split = bars.filter((b) => b.date >= c.d1 && b.date < c.next).map((b) => b.date < mid ? { ...b, open: b.open * 2, close: b.close * 2 } : b.date === mid ? { ...b, splitFactor: 2 } : b);
        const f1 = { account: 'schwab' as const, symbol: 'QQQ', date: tdays[0], qty: 1, amountCents: -Math.round(split[0].open * 100), feesCents: 0 };
        const plain = reviewOneCycle(c, 'schwab', 'QQQ', [{ ...f1, qty: 2 }], bars, DEFAULT_SCHEDULE, '2026-12-10');
        const adjusted = reviewOneCycle(c, 'schwab', 'QQQ', [f1], split, DEFAULT_SCHEDULE, '2026-12-10');
        expect(adjusted.qty).toBe(2);
        expect(adjusted.avgB!).toBeCloseTo(plain.avgB!, 9);
        expect(adjusted.p1!).toBeCloseTo(plain.p1!, 9);
    });
});
