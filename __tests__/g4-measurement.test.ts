// G4 measurement fixes: C-06 sample unit, C-08 float noise, C-09 shadow executable,
// C-10 preview pollution, C-13 Q6 caliber, C-14 unknown fills, C-15 trial start, C-22 backtest formula.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cycleTotals, protocolCycleSamples, reviewOneCycle, cycleBounds, type CycleRow } from '@/lib/review/cycle';
import { evaluateProtocol, PROTOCOL, PROTOCOL_VERSION, type ProtocolInput } from '@/lib/review/protocol';
import { DEFAULT_SCHEDULE } from '@/lib/plan-dates';
import { settleWeek, settleWeekExecutable, shouldRecordPrediction, type SimBar } from '@/lib/shadow/simulate';
import { evaluateGate } from '@/lib/shadow/gates';
import { blocksOf, classifyPlanFill, summarize, trialStart } from '@/lib/behavior';
import { dayResult, gapsFromBars as gapsMjs, sessionReference as sessionRefMjs } from '@/lib/review/markup-window-check.mjs';
import { gapsFromBars, sessionReference } from '@/lib/order-calc';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';

const row = (over: Partial<CycleRow>): CycleRow => ({
    key: '2027-01', d1: '2027-01-11', next: '2027-02-09', account: 'etf' as CycleRow['account'], symbol: 'QQQI',
    status: 'done', buys: 4, offPlan: 0, qty: 10, feesCents: 0, avgA: 100, avgB: 100, p1: 95,
    tradingDays: 20, timingUsd: 0, splitVsLumpUsd: -50, markupWindow: 500, onPlan: true, ...over,
});

describe('C-06 sample unit is the funding cycle, not the symbol', () => {
    it('three symbols in one cycle are one sample, percent from combined dollars', () => {
        const rows = [
            row({ symbol: 'A', qty: 10, avgA: 100, p1: 95, splitVsLumpUsd: -50 }),
            row({ symbol: 'B', qty: 10, avgA: 100, p1: 95, splitVsLumpUsd: -50 }),
            row({ symbol: 'C', qty: 10, avgA: 100, p1: 95, splitVsLumpUsd: -50 }),
        ];
        const s = protocolCycleSamples(rows);
        expect(s.cycles).toBe(1);
        expect(s.splitVsLumpPct).toEqual([-5]); // -150 / (3 x 1000), not three samples of -5
        expect(cycleTotals(rows).cycles).toBe(1);
        expect(cycleTotals(rows).meanSplitVsLumpUsd).toBe(-150);
    });

    it('pre-plan cycles are excluded and a zero-buy cycle between bought cycles occupies the denominator', () => {
        const rows = [
            row({ key: '2026-10', d1: '2026-10-09', next: '2026-11-09' }),
            row({ key: '2027-01' }),
            row({ key: '2027-03', d1: '2027-03-09', next: '2027-04-09' }),
        ];
        const s = protocolCycleSamples(rows);
        expect(s.cycles).toBe(3); // Jan, Feb (zero buys), Mar; Oct 2026 is before the plan
        expect(s.zeroBuyCycles).toBe(1);
        expect(s.splitVsLumpPct).toEqual([-5, 0, -5]);
    });
});

describe('C-08 float tail cannot flip the protocol', () => {
    it('same-price fills split or merged give the same average and zero gap', () => {
        const c = cycleBounds(2027, 1, DEFAULT_SCHEDULE);
        const days: string[] = [];
        for (let d = c.d1; d < c.next; d = addDays(d, 1)) if (isTradingDay(d)) days.push(d);
        const bars = days.map((date) => ({ date, open: 100, close: 100 }));
        const mk = (qtys: number[]) => qtys.map((qty, i) => ({
            account: 'etf' as CycleRow['account'], symbol: 'QQQI', date: days[i % days.length],
            qty, amountCents: -Math.round(qty * 10000), feesCents: 0,
        }));
        // 0.1-style quantities whose float sum is not exact
        const split = reviewOneCycle(c, 'etf' as CycleRow['account'], 'QQQI', mk([0.1, 0.2, 0.3, 0.7, 1.1, 2.2, 3.3, 4.4, 5.5]), bars, DEFAULT_SCHEDULE, '2027-03-01');
        const merged = reviewOneCycle(c, 'etf' as CycleRow['account'], 'QQQI', mk([17.8]), bars, DEFAULT_SCHEDULE, '2027-03-01');
        expect(split.qty).toBe(merged.qty);
        expect(split.avgA).toBe(100);
        expect(split.timingUsd).toBe(0);
        expect(split.splitVsLumpUsd).toBe(0);
    });

    it('a zero-gap sample with float-noise values does not open the monthly discussion', () => {
        const input: ProtocolInput = {
            today: '2027-04-01', timingPct: [0, 0, 0], splitVsLumpPct: [-1.4e-14, -2.8e-14, -7e-15], series: 1,
            offPlanFills: 0, regretMean: 1,
            focus: { on: { blocks: 0, offPlanFills: null, pageViews: null, regretMean: null }, off: { blocks: 0, offPlanFills: null, pageViews: null, regretMean: null } },
            withholding: { actual: null, setting: 0.3 }, idle: { waitDays: null },
        };
        const q = evaluateProtocol(input)[1];
        expect(q.id === 'splitVsLump' && q.option).toBe(false);
        expect(q.status).not.toBe('met');
    });
});

function shadowSeries(week: [number, number, number][]): SimBar[] {
    const bars: SimBar[] = [];
    let d = addDays('2027-01-04', -60);
    while (d < '2027-01-04') { if (isTradingDay(d)) bars.push({ date: d, open: 100, low: 100, close: 100 }); d = addDays(d, 1); }
    let w = '2027-01-04';
    for (const [open, low, close] of week) {
        while (!isTradingDay(w)) w = addDays(w, 1);
        bars.push({ date: w, open, low, close });
        w = addDays(w, 1);
    }
    return bars.slice(-30 - week.length);
}

describe('C-09 shadow ideal model cannot invent an edge over the executable order', () => {
    // $150 budget, $100 reference: whole-share single and ladder both collapse to 1 share at the same limit,
    // yet the continuous ideal model reports a positive edge when price dips.
    const bars = shadowSeries([[100, 99.9, 100], [99.5, 97.9, 98.5], [98.5, 98.4, 98.6], [98.6, 98.5, 98.7], [98.7, 98.6, 98.8]]);
    it('ideal edge is positive but the executable edge is exactly zero', () => {
        const ideal = settleWeek(bars, '2027-01-04')!;
        expect(ideal.ruleFill).toBeGreaterThan(ideal.shadowFill);
        const exec = settleWeekExecutable(bars, '2027-01-04', 15000)!;
        expect(exec.identical).toBe(true);
        expect(exec.edge).toBe(0);
        expect(exec.ruleValueCents).toBe(exec.shadowValueCents);
    });
    it('the gate cannot pass on ideal edges alone', () => {
        const idealEdges = Array.from({ length: 30 }, (_, i) => 0.007 + (i % 3) * 0.0004);
        const g = evaluateGate(idealEdges, 1);
        expect(g.passed).toBe(false);
        expect(g.basis).toBe('ideal');
        const withExec = evaluateGate(idealEdges, 1, idealEdges.map(() => 0));
        expect(withExec.passed).toBe(false);
        expect(withExec.noDifferenceWeeks).toBe(30);
    });
});

describe('C-10 a preview never occupies the formal shadow record', () => {
    it('only the buy date itself or later may be recorded', () => {
        expect(shouldRecordPrediction('2027-01-04', '2027-01-01')).toBe(false); // Friday preview of Monday
        expect(shouldRecordPrediction('2027-01-04', '2027-01-04')).toBe(true);
        expect(shouldRecordPrediction('2027-01-04', '2027-01-05')).toBe(true);
    });
});

describe('C-13 question 6 caliber is one versioned definition everywhere', () => {
    it('cumulative net below zero over at least 3 cycles, protocol v3, guide agrees', () => {
        expect(PROTOCOL_VERSION).toBe(3);
        const q6 = PROTOCOL.questions.find((q) => q.id === 'limitNet')!;
        expect(q6.criterion).toContain('net < 0 over >= 3 cycles');
        const guide = readFileSync(new URL('../docs/USER_GUIDE.md', import.meta.url), 'utf8');
        expect(guide).not.toContain('至少 3 个周期都为负');
        expect(guide).toContain('累计净效果');
    });
    it('-3/+1/+1 cumulative -1 triggers; that is the registered caliber', () => {
        const input: ProtocolInput = {
            today: '2027-04-01', timingPct: [], splitVsLumpPct: [], series: 1, offPlanFills: 0, regretMean: null,
            focus: { on: { blocks: 0, offPlanFills: null, pageViews: null, regretMean: null }, off: { blocks: 0, offPlanFills: null, pageViews: null, regretMean: null } },
            withholding: { actual: null, setting: 0.3 }, idle: { waitDays: null },
            limitNet: { netCents: -100, savingsCents: 200, missedCents: 300, pending: 0, cycles: 3 },
        };
        expect(evaluateProtocol(input)[5].status).toBe('met');
    });
});

describe('C-14 same-day excess is not zero deviation', () => {
    const dates = ['2027-01-04', '2027-01-11', '2027-01-18'];
    const basket = ['QQQI'];
    it('without an order-link credential an in-window buy is unknown, not on-plan', () => {
        expect(classifyPlanFill({ id: 'a', date: '2027-01-04', symbol: 'QQQI', qty: 33 }, dates, basket)).toBe('unknown');
        expect(classifyPlanFill({ id: 'b', date: '2027-01-04', symbol: 'QQQI', qty: 3, linkedQty: 3 }, dates, basket)).toBe('on');
        expect(classifyPlanFill({ id: 'c', date: '2027-01-04', symbol: 'QQQI', qty: 33, linkedQty: 3 }, dates, basket)).toBe('off');
        expect(classifyPlanFill({ id: 'd', date: '2027-01-04', symbol: 'NVDA', qty: 1 }, dates, basket)).toBe('off');
    });
    it('unknown fills make the block summary unknown instead of zero', () => {
        const t0 = Date.parse('2027-01-04T00:00:00Z');
        const blocks = blocksOf([{ at: t0 + 1000, type: 'unknown_fill' }], [], t0, t0 + 29 * 86400000);
        expect(blocks[0].unknownFills).toBe(1);
        expect(summarize(blocks).off.offPlanFills).toBeNull();
        expect(summarize(blocks).off.unknownFills).toBe(1);
    });
});

describe('C-15 focus trial start ignores unrelated rule changes', () => {
    it('a display-timezone change 60 days earlier does not move the start', () => {
        const day = 86400000;
        const start = trialStart([
            { type: 'rule_change', at: 0, setting: 'displayTimezone' },
            { type: 'page_view', at: 60 * day },
            { type: 'rule_change', at: 61 * day, setting: 'focusMode' },
        ]);
        expect(start).toBe(60 * day);
        expect(trialStart([{ type: 'rule_change', at: 0, setting: 'displayTimezone' }])).toBeNull();
    });
});

describe('C-22 window backtest uses the order-reference formula', () => {
    const bars = Array.from({ length: 80 }, (_, i) => ({
        date: addDays('2026-01-01', i), open: 50, high: 50, low: 50, close: 50,
    }));
    it('reference deducts the distribution and divides by the split, like sessionReference', () => {
        expect(sessionRefMjs(50, 2, 0.5)).toBe(sessionReference(50, 2, 0.5));
        const withDiv = bars.map((b, i) => (i === 79 ? { ...b, divCash: 0.5, low: 49.6, open: 49.7 } : b));
        const r = dayResult(withDiv, 79, 60);
        expect(r.P).toBe(4950); // (50 - 0.50) in cents, not raw 5000
    });
    it('gaps use the adjusted prior close and the low is compared unrounded', () => {
        const withSplit = bars.map((b, i) => (i === 79 ? { ...b, splitFactor: 2, open: 25.4, low: 25.004, close: 25 } : b));
        expect(gapsMjs(withSplit, 79, 60)[0]).toBeCloseTo(gapsFromBars(withSplit, 79, 60)[0], 12);
        // limit from P=2500 at 0.5% = 2512; low 25.004 rounds to 2500 but is above a 2500 limit
        const tight = bars.map((b, i) => (i === 79 ? { ...b, open: 50.4, low: 50.004, close: 50 } : b));
        const r = dayResult(tight, 79, 60); // P=5000, markup 0.3% (no gaps) -> L=5015, low below it
        expect(r.L).toBe(5015);
        const above = bars.map((b, i) => (i === 79 ? { ...b, open: 50.2, low: 50.154, close: 50 } : b));
        expect(dayResult(above, 79, 60).filled).toBe(false); // 50.154 > 50.15, rounding first would fill
    });
});
