// R56: fill quality (B197–B201). Pure functions; the storage side is in fill-quality-db.test.ts.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    compareFill, missedBuys, missedCostCents, qualityByCycle, qualityRows, recomputedLimit, summarizeQuality, vwapFromIntraday,
    type QualityBar, type QualityFill,
} from '@/lib/review/fill-quality';
import { lastTradingDayOfWeek } from '@/lib/shadow/simulate';
import { capOf, gapsFromBars, markupFromGaps } from '@/lib/order-calc';
import { evaluateProtocol, PROTOCOL, QUESTION_IDS } from '@/lib/review/protocol';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// Weekdays from 2026-10-01, flat at `price` (no gaps: markup 0.3%)
function flat(until: string, price: number): QualityBar[] {
    const out: QualityBar[] = [];
    for (let t = Date.UTC(2026, 9, 1); ; t += 86400000) {
        const d = new Date(t).toISOString().slice(0, 10);
        if (d > until) break;
        const w = new Date(t).getUTCDay();
        if (w !== 0 && w !== 6) out.push({ date: d, open: price, high: price, low: price, close: price });
    }
    return out;
}

describe('comparison prices (B197)', () => {
    it('O=50 H=51 L=49 C=50.6, fill 50.2: +0.40% against the open, typical 50.2 and 0.00% against it', () => {
        const c = compareFill(50.2, { open: 50, high: 51, low: 49, close: 50.6 });
        expect(c.vsOpenPct).toBeCloseTo(0.4, 10);
        expect(c.typical).toBeCloseTo(50.2, 10);
        expect(c.vsTypicalPct).toBeCloseTo(0, 10);
        expect(c.vsClosePct).toBeCloseTo(((50.2 - 50.6) / 50.6) * 100, 10);
        expect(c.vsIexPct).toBeNull();
        expect(compareFill(50.2, { open: 50, high: 51, low: 49, close: 50.6 }, 50.1).vsIexPct).toBeCloseTo((0.1 / 50.1) * 100, 10);
    });
    it('no bar: every comparison is empty', () => {
        expect(compareFill(50, null)).toEqual({ vsOpenPct: null, vsClosePct: null, typical: null, vsTypicalPct: null, vsIexPct: null });
    });
});

describe('IEX average (B198)', () => {
    it('volume-weighted typical price of the 5-minute bars', () => {
        const bars = [
            { high: 51, low: 49, close: 50, volume: 100 },   // typical 50
            { high: 52, low: 50, close: 51, volume: 300 },   // typical 51
            { high: 60, low: 60, close: 60 },                // no volume: left out
        ];
        expect(vwapFromIntraday(bars)).toBeCloseTo((50 * 100 + 51 * 300) / 400, 10);
        expect(vwapFromIntraday([{ high: 1, low: 1, close: 1 }])).toBeNull();
    });
});

describe('recomputed limit', () => {
    it('the order card rule on the bars known that morning', () => {
        const bars = flat('2026-12-11', 50.25);
        const r = recomputedLimit(bars, '2026-12-14', 'etf')!;
        const i = bars.length - 1;
        expect(r).toEqual({ P: 5025, markup: markupFromGaps(gapsFromBars(bars, i, 60)), L: capOf(5025, markupFromGaps(gapsFromBars(bars, i, 60))) });
        expect(r.L).toBe(5040);
        // a bar on the day itself is never used
        expect(recomputedLimit([...bars, { date: '2026-12-14', open: 99, high: 99, low: 99, close: 99 }], '2026-12-14', 'etf')).toEqual(r);
    });
});

describe('missed buys (B199)', () => {
    const bars = { QQQI: flat('2026-12-31', 50.25) };
    const base = {
        weekEnd: lastTradingDayOfWeek, barsBySymbol: bars, plannedSymbol: () => 'QQQI',
        plannedAmount: (_d: string, L: number) => 10 * L, // 10 shares at the limit
    };
    const fill = (id: string, date: string, price: number): QualityFill => ({ id, account: 'schwab', symbol: 'QQQI', date, qty: 10, price });

    it('no buy that week → one missed buy; next week at 51 with L 50.40 and 10 shares → 600 cents', () => {
        expect(missedCostCents(5100, 5040, 10)).toBe(600);
        const m = missedBuys({ ...base, dates: ['2026-12-08', '2026-12-15'], fills: [fill('a', '2026-12-09', 50.3), fill('b', '2026-12-22', 51)] });
        expect(m).toEqual([{ date: '2026-12-15', symbol: 'QQQI', limit: 5040, plannedShares: 10, next: { date: '2026-12-22', price: 51 }, costCents: 600, status: 'done', settledShares: 10, remainingShares: 0, basis: 'recomputed', reason: null }]);
    });
    it('no later buy yet → pending', () => {
        const m = missedBuys({ ...base, dates: ['2026-12-15'], fills: [fill('a', '2026-12-09', 50.3)] });
        expect(m).toMatchObject([{ date: '2026-12-15', next: null, costCents: null, status: 'pending' }]);
    });
    it('a buy later in the same week is not a missed buy; a date the plan skips (amount 0) is not either', () => {
        expect(missedBuys({ ...base, dates: ['2026-12-15'], fills: [fill('a', '2026-12-18', 50.3)] })).toEqual([]);
        expect(missedBuys({ ...base, dates: ['2026-12-15'], fills: [], plannedAmount: () => 0 })).toEqual([]);
    });
    it('no amount typed for the cycle and no other evidence → not a missed buy, not in the denominator (D3/B-14)', () => {
        const m = missedBuys({ ...base, dates: ['2026-12-15'], fills: [fill('b', '2026-12-22', 51)], plannedAmount: () => null });
        expect(m).toEqual([]);
    });
});

describe('net effect (B200)', () => {
    it('Σ limit savings − Σ missed cost, integer cents, per cycle and since the start', () => {
        const day = (date: string): QualityBar => ({ date, open: 50, high: 50.5, low: 49.5, close: 50 });
        const bars = { QQQI: [...flat('2026-11-27', 50), day('2026-11-30'), day('2026-12-01'), day('2026-12-08')] };
        const fills: QualityFill[] = [
            { id: '1', account: 'schwab', symbol: 'QQQI', date: '2026-11-30', qty: 10, price: 49.9 },  // (50 − 49.9) × 10 = 100
            { id: '2', account: 'schwab', symbol: 'QQQI', date: '2026-12-01', qty: 4, price: 50 },     // 0
            { id: '3', account: 'ibkr', symbol: 'QQQI', date: '2026-12-08', qty: 2.5, price: 49.8 },   // 0.2 × 2.5 = 50
        ];
        const rows = qualityRows(fills, bars, new Map(), () => 'etf');
        expect(rows.map((r) => r.savingsCents)).toEqual([50, 0, 100]);
        const missed = [{ date: '2026-12-15', symbol: 'QQQI', limit: 5040, plannedShares: 10, next: { date: '2026-12-22', price: 51 }, costCents: 600, status: 'done' as const, settledShares: 10, remainingShares: 0, basis: 'recomputed' as const, reason: null }];
        const total = summarizeQuality(rows, missed, 2);
        expect(total).toMatchObject({ filled: 3, planned: 3, filledWindows: 2, missed: 1, pending: 0, savingsCents: 150, savingsFills: 3, missedCents: 600, netCents: -450, counted: 4 });
        expect(total.endedSavingsCents + total.openSavingsCents + total.otherSavingsCents).toBe(total.savingsCents);
        expect(Number.isInteger(total.netCents)).toBe(true);
        const key = (d: string) => (d < '2026-12-08' ? '2026-11' : '2026-12');
        const { cycles } = qualityByCycle(rows, missed, ['2026-12-01', '2026-12-08', '2026-12-15'], key);
        expect(cycles.map((c) => [c.key, c.savingsCents, c.missedCents, c.netCents])).toEqual([['2026-12', 50, 600, -550], ['2026-11', 100, 0, 100]]);
    });
});

describe('only plan buys within their limit count (test report BUG-05/06)', () => {
    const day = (date: string, open: number): QualityBar => ({ date, open, high: open + 1, low: open - 1, close: open });
    it('off-plan fills, fills with no limit and fills above the limit show no savings and stay out of the totals', () => {
        const bars = {
            QQQI: [...flat('2026-11-27', 50), day('2026-11-30', 50)],
            SPCX: [day('2026-06-08', 30)], // no previous close: no limit to recompute
            QQQM: [...flat('2026-11-27', 290), day('2026-11-30', 295.6)],
        };
        const fills: QualityFill[] = [
            { id: 'plan', account: 'etf', symbol: 'QQQI', date: '2026-11-30', qty: 10, price: 49.9 },
            { id: 'nolimit', account: 'etf', symbol: 'SPCX', date: '2026-06-08', qty: 5, price: 26 },
            { id: 'above', account: 'etf', symbol: 'QQQM', date: '2026-11-30', qty: 1, price: 295.46 },
            { id: 'offplan', account: 'stock', symbol: 'QQQI', date: '2026-11-30', qty: 3, price: 49 },
        ];
        const rows = qualityRows(fills, bars, new Map(), () => 'etf', (f) => f.account === 'etf');
        const by = Object.fromEntries(rows.map((r) => [r.id, r]));
        expect(by.plan.savingsCents).toBe(100);
        expect(by.nolimit.limit).toBeNull();
        expect(by.nolimit.savingsCents).toBeNull();
        expect(by.above.withinLimit).toBe(false);
        expect(by.above.savingsCents).toBeNull(); // was +$0.14 although it filled above the limit
        expect(by.offplan.plan).toBe(false);
        expect(by.offplan.savingsCents).toBeNull();
        const total = summarizeQuality(rows, [], 1);
        expect(total).toMatchObject({ savingsCents: 100, netCents: 100, counted: 1 });
    });
});

describe('protocol question 6', () => {
    it('limitNet joins v2', () => {
        expect(QUESTION_IDS.at(-1)).toBe('limitNet');
        expect(PROTOCOL.questions.map((q) => q.id)).toEqual([...QUESTION_IDS]);
        const input = {
            today: '2026-12-11', timingPct: [], splitVsLumpPct: [], series: 1, offPlanFills: 0, regretMean: null,
            focus: { on: { blocks: 0, offPlanFills: null, pageViews: null, regretMean: null }, off: { blocks: 0, offPlanFills: null, pageViews: null, regretMean: null } },
            withholding: { actual: null, setting: 0.3 }, idle: { waitDays: null },
        };
        expect(evaluateProtocol(input).at(-1)).toMatchObject({ id: 'limitNet', status: 'insufficient' });
        const q = (cycles: number, netCents: number) => evaluateProtocol({ ...input, limitNet: { netCents, savingsCents: 0, missedCents: 0, pending: 0, cycles } }).at(-1);
        expect(q(2, -100)).toMatchObject({ status: 'insufficient' });
        expect(q(3, -100)).toMatchObject({ status: 'met' });
        expect(q(3, 100)).toMatchObject({ status: 'running' });
    });
});

describe('no advice (B201)', () => {
    it('the fill quality texts and screens never say what to do next time', () => {
        const banned = /下次应该|下次要|建议提高|建议降低|应该提高|应该降低|应提高|应降低|提高限价|降低限价|should|recommend|next time|raise the limit|lower the limit/i;
        for (const lang of ['zh', 'en']) {
            const m = JSON.parse(read(`messages/${lang}.json`));
            const texts = [
                ...Object.entries(m.Performance).filter(([k]) => k.startsWith('quality')).map(([, v]) => v as string),
                m.Performance.protocolQ.limitNet, m.Performance.protocolCriterion.limitNet, m.Performance.protocolThen.limitNet,
                m.Performance.protocolLimitNet, m.LedgerPage.qualityMark,
            ];
            expect(texts.length).toBeGreaterThan(10);
            for (const s of texts) expect(s).not.toMatch(banned);
        }
        for (const f of ['components/review/FillQualityTable.tsx', 'lib/review/fill-quality.ts']) expect(read(f)).not.toMatch(/下次应该|建议提高|建议降低/);
    });
});
