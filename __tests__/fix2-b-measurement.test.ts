// Fix round B (measurement/review): B-2..B-6, L6-07/08/12, L3-7/10 reproduction tests.
import { describe, expect, it } from 'vitest';
import { protocolCycleSamples, type CycleRow } from '@/lib/review/cycle';
import { evaluateProtocol, MIN_ECONOMIC_PCT, type ProtocolInput } from '@/lib/review/protocol';
import { settleWeek, settleWeekExecutable, shouldRecordPrediction, type SimBar } from '@/lib/shadow/simulate';
import { missedBuys, qualityRows, savedLimitAllocations, type QualityBar, type QualityFill } from '@/lib/review/fill-quality';
import { linkedQtyByFill } from '@/lib/behavior';
import { dayResult, sessionReference as sessionRefMjs } from '@/lib/review/markup-window-check.mjs';
import { sessionReference } from '@/lib/order-calc';
import { productCents } from '@/lib/ledger/money';
import { lastTradingDayOfWeek } from '@/lib/shadow/simulate';

const row = (over: Partial<CycleRow>): CycleRow => ({
    key: '2027-01', d1: '2027-01-11', next: '2027-02-09', account: 'etf' as CycleRow['account'], symbol: 'QQQI',
    status: 'done', buys: 4, offPlan: 0, qty: 10, feesCents: 0, avgA: 100, avgB: 100, p1: 99.9,
    tradingDays: 20, timingUsd: 0, splitVsLumpUsd: -1, markupWindow: 500, onPlan: true, ...over,
});

describe('B-2 zero-buy cycles do not vanish from the denominator', () => {
    it('a confirmed zero-buy cycle before the first buy occupies the denominator (Dec zero flips Q2)', () => {
        const rows = [row({ key: '2027-01' }), row({ key: '2027-02' }), row({ key: '2027-03' })];
        const s = protocolCycleSamples(rows, new Set(), { evidenceKeys: new Set(['2026-12', '2027-01', '2027-02', '2027-03']), throughKey: '2027-03' });
        expect(s.cycles).toBe(4);
        expect(s.zeroBuyCycles).toBe(1);
        expect(s.splitVsLumpPct).toEqual([0, -0.1, -0.1, -0.1]);
    });
    it('confirmed zero-buy cycles after buying stops occupy the denominator', () => {
        const rows = [row({ key: '2027-01' })];
        const s = protocolCycleSamples(rows, new Set(), { evidenceKeys: new Set(['2027-01', '2027-02', '2027-03', '2027-04']), throughKey: '2027-04' });
        expect(s.cycles).toBe(4);
        expect(s.zeroBuyCycles).toBe(3);
    });
    it('an incomplete cycle is labelled, not silently dropped or zero-filled; a partly incomplete cycle is not a partial sample', () => {
        const rows = [
            row({ key: '2027-01' }),
            row({ key: '2027-02', status: 'incomplete', avgB: null, p1: null, timingUsd: null, splitVsLumpUsd: null }),
            row({ key: '2027-03' }),
            row({ key: '2027-03', symbol: 'BBB', status: 'incomplete', avgB: null, p1: null, timingUsd: null, splitVsLumpUsd: null }),
            row({ key: '2027-04', avgA: 0, splitVsLumpUsd: null, timingUsd: null }),
        ];
        const s = protocolCycleSamples(rows, new Set(), { evidenceKeys: new Set(['2027-01', '2027-02', '2027-03', '2027-04']), throughKey: '2027-04' });
        expect(s.cycles).toBe(1); // only Jan is measurable; Feb/Mar/Apr are incomplete, never zero
        expect(s.incompleteCycles).toBe(3);
        expect(s.incompleteKeys).toEqual(['2027-02', '2027-03', '2027-04']);
        expect(s.zeroBuyCycles).toBe(0);
    });
    it('without plan evidence, cycles before the first buy are not invented', () => {
        const s = protocolCycleSamples([row({ key: '2027-01' }), row({ key: '2027-02' })]);
        expect(s.cycles).toBe(2);
        expect(s.zeroBuyCycles).toBe(0);
    });
});

// Mon 2027-01-04 .. Fri 2027-01-08, with enough prior flat bars for markup; Wed ex-div $2, price 100 -> 98.
function divWeek(): SimBar[] {
    const bars: SimBar[] = [];
    for (let d = new Date('2026-11-02T00:00:00Z'); d < new Date('2027-01-04T00:00:00Z'); d = new Date(d.getTime() + 86400000)) {
        const w = d.getUTCDay();
        if (w !== 0 && w !== 6) bars.push({ date: d.toISOString().slice(0, 10), open: 100, low: 100, close: 100 });
    }
    bars.push(
        { date: '2027-01-04', open: 100, low: 100, close: 100 },
        { date: '2027-01-05', open: 100, low: 100, close: 100 },
        { date: '2027-01-06', open: 98, low: 98, close: 98, divCash: 2 },
        { date: '2027-01-07', open: 98, low: 98, close: 98 },
        { date: '2027-01-08', open: 98, low: 98, close: 98 },
    );
    return bars;
}

describe('B-3 dividend-week shadow has no fake edge', () => {
    it('executable replay counts dividend cash: rule 2 shares get $4, ladder 1+later gets $2, values equal', () => {
        const exec = settleWeekExecutable(divWeek(), '2027-01-04', 30000)!;
        expect(exec.ruleValueCents).toBe(30000);
        expect(exec.shadowValueCents).toBe(30000);
        expect(exec.edge).toBe(0);
    });
    it('ideal model effective prices count dividend cash', () => {
        const f = settleWeek(divWeek(), '2027-01-04')!;
        expect(f.ruleFill).toBe(9800); // paid 100, received $2 dividend
        expect(f.shadowFill).toBe(9800);
    });
    it('executable replay refuses a missing intermediate session and a fill after the Friday deadline', () => {
        const bars = divWeek().filter((b) => b.date !== '2027-01-05');
        expect(settleWeekExecutable(bars, '2027-01-04', 30000)).toBeNull();
        const rises: Record<string, number> = { '2027-01-04': 105, '2027-01-05': 110, '2027-01-06': 115, '2027-01-07': 120, '2027-01-08': 125 };
        const gapUp = divWeek().map((b) => b.date >= '2027-01-04' ? { ...b, open: rises[b.date], low: rises[b.date], close: rises[b.date], divCash: 0 } : b);
        gapUp.push({ date: '2027-01-11', open: 80, low: 80, close: 80 });
        expect(settleWeekExecutable(gapUp, '2027-01-04', 30000)).toBeNull();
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
const missedBase = {
    weekEnd: lastTradingDayOfWeek, barsBySymbol: { QQQI: flat('2026-10-01', '2027-03-01', 100) },
    plannedSymbol: () => 'QQQI', plannedAmount: () => 100_300, // 10 shares at limit 10030
};

describe('B-4 missed buys are share-aware', () => {
    it('a 0.01-share window fill does not erase a 10-share missed buy', () => {
        const m = missedBuys({ ...missedBase, dates: ['2027-01-11'], fills: [fill('a', '2027-01-11', 100, 0.01), fill('b', '2027-01-19', 110, 10)] });
        expect(m).toHaveLength(1);
        expect(m[0].plannedShares).toBeCloseTo(9.99, 6);
        expect(m[0].costCents).toBe(Math.round(9.99 * 970));
        expect(m[0].status).toBe('done');
    });
    it('a 0.01-share next buy settles only 0.01 shares; the rest stays pending', () => {
        const m = missedBuys({ ...missedBase, dates: ['2027-01-11'], fills: [fill('b', '2027-01-19', 110, 0.01)] });
        expect(m[0].status).toBe('partial');
        expect(m[0].settledShares).toBeCloseTo(0.01, 6);
        expect(m[0].remainingShares).toBeCloseTo(9.99, 6);
        expect(m[0].costCents).toBe(Math.round(0.01 * 970));
    });
    it('two missed weeks cannot both settle against one next buy', () => {
        const m = missedBuys({ ...missedBase, dates: ['2027-01-11', '2027-01-18'], fills: [fill('b', '2027-01-26', 110, 10)] });
        expect(m).toHaveLength(2);
        expect(m[0].status).toBe('done');
        expect(m[0].costCents).toBe(9700);
        expect(m[1].status).toBe('pending');
        expect(m[1].costCents).toBeNull();
        expect(m.reduce((s, x) => s + (x.costCents ?? 0), 0)).toBe(9700);
    });
    it('same-day next buys at two prices settle at the quantity-weighted price, whatever the ids', () => {
        const a = missedBuys({ ...missedBase, dates: ['2027-01-11'], fills: [fill('a', '2027-01-19', 110), fill('z', '2027-01-19', 90)] });
        const b = missedBuys({ ...missedBase, dates: ['2027-01-11'], fills: [fill('z', '2027-01-19', 110), fill('a', '2027-01-19', 90)] });
        expect(a).toEqual(b);
        expect(a[0].next?.price).toBe(100); // VWAP of 10@110 + 10@90
        expect(a[0].costCents).toBe(-300);
    });
});

describe('B-5 behavior linked quantity reads the real ticket shape', () => {
    it('ticket is a leg array; amount legs (hundredths null) count reserved/limit shares', () => {
        const placed = [{ data: { ticket: [
            { limit: 10030, hundredths: 1000, reserved: 100300, duration: 'Day', state: 'open', fills: ['f1'] },
            { limit: 9900, hundredths: null, reserved: 49500, duration: 'GTC', state: 'open', fills: ['f2'] },
        ] } }];
        const fills = [{ id: 'f1', date: '2027-01-11', qty: 10 }, { id: 'f2', date: '2027-01-12', qty: 5 }];
        const linked = linkedQtyByFill(placed, fills);
        expect(linked.get('f1')).toBe(10);
        expect(linked.get('f2')).toBe(5);
    });
});

describe('L6-07 saved limit follows the linked fill, not the day', () => {
    it('only the linked fill gets its leg limit; an unlinked same-day excess does not', () => {
        const bars = { QQQI: [...flat('2026-10-01', '2027-01-08', 100),
            { date: '2027-01-11', open: 100, high: 100, low: 100, close: 100 },
            { date: '2027-01-13', open: 100, high: 100, low: 100, close: 100 }] };
        const fills = [fill('linked', '2027-01-13', 99.5, 5), fill('excess', '2027-01-11', 100.2, 5)];
        const alloc = savedLimitAllocations([{ limit: 9900, shares: 5, fills: ['linked'] }], fills);
        const rows = qualityRows(fills, bars, new Map(), () => 'etf', () => true, alloc);
        const linked = rows.find((r) => r.id === 'linked')!;
        const excess = rows.find((r) => r.id === 'excess')!;
        expect(linked.limit).toBe(9900); // its own leg, even though it filled two days later (GTC)
        expect(linked.limitBasis).toBe('saved');
        expect(excess.limitBasis).toBe('recomputed'); // not the saved leg's limit by date
    });
    it('savings count only the linked share quantity of a fill', () => {
        const bars = { QQQI: [...flat('2026-10-01', '2027-01-08', 100),
            { date: '2027-01-11', open: 100, high: 100, low: 100, close: 100 }] };
        const fills = [fill('a', '2027-01-11', 99, 10)];
        const alloc = savedLimitAllocations([{ limit: 10030, shares: 4, fills: ['a'] }], fills);
        const [r] = qualityRows(fills, bars, new Map(), () => 'etf', () => true, alloc);
        expect(r.savingsCents).toBe(400); // (100-99) x 4 linked shares, not x10
    });
});

describe('L3-7 / L3-10 / L6-12', () => {
    it('a formal shadow record needs a verified session adjustment, not just the buy date', () => {
        expect(shouldRecordPrediction('2027-01-04', '2027-01-04', false)).toBe(false);
        expect(shouldRecordPrediction('2027-01-04', '2027-01-04', true)).toBe(true);
        expect(shouldRecordPrediction('2027-01-11', '2027-01-08', true)).toBe(false);
    });
    it('an economically negligible consistent difference does not open the monthly discussion', () => {
        const input: ProtocolInput = {
            today: '2027-04-01', timingPct: [0, 0, 0], splitVsLumpPct: [-0.0001, -0.0001, -0.0001], series: 1,
            offPlanFills: 0, regretMean: 1,
            focus: { on: { blocks: 0, offPlanFills: null, pageViews: null, regretMean: null }, off: { blocks: 0, offPlanFills: null, pageViews: null, regretMean: null } },
            withholding: { actual: null, setting: 0.3 }, idle: { waitDays: null },
        };
        const q = evaluateProtocol(input)[1];
        expect(MIN_ECONOMIC_PCT).toBe(0.1);
        expect(q.id === 'splitVsLump' && q.option).toBe(false);
        expect(q.status).not.toBe('met');
        // a difference beyond the threshold still can
        const big = evaluateProtocol({ ...input, splitVsLumpPct: [-0.2, -0.21, -0.19] })[1];
        expect(big.id === 'splitVsLump' && big.option).toBe(true);
    });
    it('markup-window backtest reference matches the order card at half-cent boundaries', () => {
        for (let closeC = 100; closeC <= 200; closeC += 7) {
            for (const div of [0.005, 0.095, 0.505, 1.005]) {
                const close = closeC / 100;
                expect(productCents(1, sessionRefMjs(close, 1, div))).toBe(productCents(1, sessionReference(close, 1, div)));
            }
        }
        const bars = [
            { date: '2027-01-04', open: 1.13, high: 1.13, low: 1.13, close: 1.13 },
            { date: '2027-01-05', open: 1.04, high: 1.04, low: 1.04, close: 1.04, divCash: 0.095 },
        ];
        expect(dayResult(bars, 1, 500).P).toBe(104); // 1.13 - 0.095 = 1.035 -> 104, not 103
    });
});
