// Fix round 3 batch E (measurement evidence seams): regress-L6 N1/N3, regress-L3 split quantity basis.
// N2 (monthHistory point-in-time evidence in protocol-store / shadow store) is in fix3-e-db.test.ts.
import { describe, expect, it } from 'vitest';
import { protocolCycleSamples, type CycleRow } from '@/lib/review/cycle';
import { missedBuys, type QualityBar, type QualityFill } from '@/lib/review/fill-quality';
import { lastTradingDayOfWeek } from '@/lib/shadow/simulate';

const row = (over: Partial<CycleRow>): CycleRow => ({
    key: '2027-01', d1: '2027-01-11', next: '2027-02-09', account: 'etf' as CycleRow['account'], symbol: 'QQQI',
    status: 'done', buys: 4, offPlan: 0, qty: 10, feesCents: 0, avgA: 100, avgB: 100, p1: 99.9,
    tradingDays: 20, timingUsd: 0, splitVsLumpUsd: -1, markupWindow: 500, onPlan: true, ...over,
});

describe('N1 zero-buy denominator: no-evidence months outside the bought range are not invented', () => {
    it('evidence only in 2026-12, first buy 2027-03: Jan/Feb without evidence do not count as zero', () => {
        const s = protocolCycleSamples([row({ key: '2027-03' })], new Set(),
            { evidenceKeys: new Set(['2026-12']), throughKey: '2027-03' });
        expect(s.cycles).toBe(2); // Dec (evidence zero) + Mar (bought); Jan/Feb skipped, not zero-filled
        expect(s.zeroBuyCycles).toBe(1);
        expect(s.splitVsLumpPct).toEqual([0, -0.1]);
    });
    it('evidence only in 2027-06, last buy 2027-03: Apr/May without evidence do not count as zero', () => {
        const s = protocolCycleSamples([row({ key: '2027-03' })], new Set(),
            { evidenceKeys: new Set(['2027-06']), throughKey: '2027-06' });
        expect(s.cycles).toBe(2);
        expect(s.zeroBuyCycles).toBe(1);
        expect(s.splitVsLumpPct).toEqual([-0.1, 0]);
    });
    it('each evidence month outside the bought range counts; the gap between evidence months does not', () => {
        const s = protocolCycleSamples([row({ key: '2027-03' })], new Set(),
            { evidenceKeys: new Set(['2026-12', '2027-02']), throughKey: '2027-03' });
        expect(s.cycles).toBe(3); // Dec + Feb evidence zeros + Mar; Jan skipped
        expect(s.zeroBuyCycles).toBe(2);
    });
    it('a zero-buy cycle between two bought cycles still occupies the denominator without evidence', () => {
        const s = protocolCycleSamples([row({ key: '2027-01' }), row({ key: '2027-03' })]);
        expect(s.cycles).toBe(3);
        expect(s.zeroBuyCycles).toBe(1);
    });
});

describe('N3 incomplete cycles keep their off-plan fills in the Q2 gate count', () => {
    it('an incomplete cycle with offPlan=3 is not dropped from offPlanFills', () => {
        const s = protocolCycleSamples([
            row({ key: '2027-01' }),
            row({ key: '2027-02', status: 'incomplete', offPlan: 3, avgB: null, p1: null, timingUsd: null, splitVsLumpUsd: null }),
        ], new Set(), { evidenceKeys: new Set(['2027-01', '2027-02']), throughKey: '2027-02' });
        expect(s.incompleteKeys).toEqual(['2027-02']);
        expect(s.cycles).toBe(1);
        expect(s.offPlanFills).toBe(3);
    });
    it('a partly incomplete cycle counts off-plan fills from every symbol row of the cycle', () => {
        const s = protocolCycleSamples([
            row({ key: '2027-01' }),
            row({ key: '2027-02', offPlan: 2 }),
            row({ key: '2027-02', symbol: 'BBB', status: 'incomplete', offPlan: 1, avgB: null, p1: null, timingUsd: null, splitVsLumpUsd: null }),
        ]);
        expect(s.incompleteKeys).toEqual(['2027-02']);
        expect(s.offPlanFills).toBe(3);
    });
});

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
const fill = (id: string, date: string, price: number, qty = 10, symbol = 'QQQI'): QualityFill =>
    ({ id, account: 'etf', symbol, date, qty, price });
// Planned: 10 shares at limit 10030 (flat 100 reference). A split on `splitDate` halves the price after it.
const splitBase = (splitDate: string, factor = 2) => ({
    weekEnd: lastTradingDayOfWeek,
    barsBySymbol: {
        QQQI: flat('2026-10-01', '2027-03-01', 100).map((b) => b.date < splitDate ? b
            : { ...b, open: 100 / factor, high: 100 / factor, low: 100 / factor, close: 100 / factor,
                ...(b.date === splitDate ? { splitFactor: factor } : {}) }),
    },
    plannedSymbol: () => 'QQQI', plannedAmount: () => 100_300,
});

describe('L3 split quantity basis: settling quantities are converted to the planned-date share basis', () => {
    it('two missed weeks of 10 shares, 2:1 split, next buy 20 post-split shares settles only the first week', () => {
        const m = missedBuys({ ...splitBase('2027-01-20'), dates: ['2027-01-11', '2027-01-18'],
            fills: [fill('b', '2027-01-26', 55, 20)] });
        expect(m).toHaveLength(2);
        expect(m[0].status).toBe('done');
        expect(m[0].settledShares).toBeCloseTo(10, 6);
        expect(m[0].costCents).toBe(9700); // (55*2 - 100.30) x 10
        expect(m[1].status).toBe('pending'); // 20 post-split shares = 10 pre-split: already spent on week 1
        expect(m[1].settledShares).toBe(0);
        expect(m[1].remainingShares).toBeCloseTo(10, 6);
        expect(m[1].costCents).toBeNull();
        expect(m.reduce((s, x) => s + (x.costCents ?? 0), 0)).toBe(9700);
    });
    it('one missed week of 10 shares, next buy 10 post-split shares settles only half', () => {
        const m = missedBuys({ ...splitBase('2027-01-20'), dates: ['2027-01-11'],
            fills: [fill('b', '2027-01-26', 55, 10)] });
        expect(m).toHaveLength(1);
        expect(m[0].status).toBe('partial');
        expect(m[0].settledShares).toBeCloseTo(5, 6);
        expect(m[0].remainingShares).toBeCloseTo(5, 6);
        expect(m[0].costCents).toBe(4850);
    });
    it('a split inside the window: buying 10 post-split shares in-window leaves 5 planned shares missed', () => {
        const m = missedBuys({ ...splitBase('2027-01-13'), dates: ['2027-01-11'],
            fills: [fill('a', '2027-01-14', 50, 10)] });
        expect(m).toHaveLength(1);
        expect(m[0].plannedShares).toBeCloseTo(5, 6);
        expect(m[0].status).toBe('pending');
        // buying the full post-split equivalent (20 shares) in-window leaves nothing missed
        const full = missedBuys({ ...splitBase('2027-01-13'), dates: ['2027-01-11'],
            fills: [fill('a', '2027-01-14', 50, 20)] });
        expect(full).toEqual([]);
    });
    it('a reverse split converts the other way: 5 post-split shares settle a 10-share miss', () => {
        const m = missedBuys({ ...splitBase('2027-01-20', 0.5), dates: ['2027-01-11'],
            fills: [fill('b', '2027-01-26', 220, 5)] });
        expect(m).toHaveLength(1);
        expect(m[0].status).toBe('done');
        expect(m[0].settledShares).toBeCloseTo(10, 6);
        expect(m[0].costCents).toBe(9700); // (220*0.5 - 100.30) x 10
    });
});
