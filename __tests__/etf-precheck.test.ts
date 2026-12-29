// R57: the pre-add check (B202–B204, B206). Pure functions and the card's wording; the save snapshot is in
// etf-precheck-db.test.ts (B205).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { commonHoldings, distributionsOf, drawdownOf, drawdownRows, etfPreCheck, overlapPct, weightsOf } from '@/lib/etf-check';
import type { SeriesBar } from '@/lib/chart/series';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const w = (o: Record<string, number>) => weightsOf(Object.entries(o).map(([symbol, weight]) => ({ symbol, name: symbol, weight })));

describe('overlap (B202)', () => {
    it('A{X 50%, Y 50%} and B{X 30%, Z 70%} → 30%', () => {
        expect(overlapPct(w({ X: 50, Y: 50 }), w({ X: 30, Z: 70 }))).toBe(30);
        expect(overlapPct(w({ X: 30, Z: 70 }), w({ X: 50, Y: 50 }))).toBe(30);
        expect(overlapPct(w({ X: 100 }), w({ Y: 100 }))).toBe(0);
    });
    it('common holdings: largest shared weight first, at most 10, with the basket ETF it is shared with', () => {
        const fresh = w(Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`S${i}`, 14 - i])));
        const c = commonHoldings(fresh, { QQQI: w(Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`S${i}`, 5]))), JEPQ: w({ S0: 9 }) });
        expect(c).toHaveLength(10);
        expect(c[0]).toMatchObject({ key: 'S0', common: 9, with: 'JEPQ' });
        expect(c[1]).toMatchObject({ key: 'S1', common: 5, with: 'QQQI' });
    });
    it('no holdings for the new ETF: overlap is null ("no holdings data")', () => {
        const r = etfPreCheck({ symbol: 'NEW', bars: [], withholding: 0.3, holdings: null, basket: { QQQI: w({ X: 100 }) }, reference: null, expenseRatio: null, netAssets: null });
        expect(r.overlap).toBeNull();
        expect(r.common).toEqual([]);
    });
});

describe('drawdown (B203)', () => {
    const pts = [
        { date: '2026-01-02', value: 100 }, { date: '2026-02-02', value: 120 }, { date: '2026-03-02', value: 90 }, { date: '2026-04-01', value: 125 },
    ];
    it('100 → 120 → 90 → 125: −25%, from the 120 high to the recovery', () => {
        const d = drawdownOf(pts)!;
        expect(d.maxDrawdownPct).toBeCloseTo(-25, 10);
        expect([d.peak, d.trough]).toEqual(['2026-02-02', '2026-03-02']);
        expect([d.longestDays, d.longestFrom, d.longestRecovered]).toEqual([58, '2026-02-02', true]); // Feb 2 → Apr 1
    });
    it('still under water at the end counts to the last bar', () => {
        const d = drawdownOf(pts.slice(0, 3))!;
        expect([d.longestDays, d.longestRecovered]).toEqual([28, false]);
    });
    it('uses the after-tax total return, not the price', () => {
        // flat price 10 with a 1.00 distribution on day 2: the price line never moves, total return does
        const bars: SeriesBar[] = [
            { date: '2026-01-02', open: 10, high: 10, low: 10, close: 10, divCash: 0, splitFactor: 1 },
            { date: '2026-01-05', open: 10, high: 10, low: 10, close: 10, divCash: 1, splitFactor: 1 },
            { date: '2026-01-06', open: 9, high: 9, low: 9, close: 9, divCash: 0, splitFactor: 1 },
        ];
        const r = etfPreCheck({ symbol: 'X', bars, withholding: 0.3, holdings: null, basket: {}, reference: null, expenseRatio: null, netAssets: null });
        // after tax: shares × 1.07 on day 2 (10.7), then 1.07 × 9 = 9.63 → −10% from the 10.7 high
        expect(r.drawdown!.all!.maxDrawdownPct).toBeCloseTo((9.63 / 10.7 - 1) * 100, 8);
        expect(r.drawdown!.short).toBe(true);
    });
    it('last year and all history; the reference is cut to the same window', () => {
        const line = Array.from({ length: 900 }, (_, i) => ({ date: new Date(Date.UTC(2023, 0, 1) + i * 86400000 * 1.5).toISOString().slice(0, 10), value: 100 + (i % 50) }));
        const rows = drawdownRows(line, line[400].date);
        expect(rows.all!.from).toBe(line[400].date);
        expect(rows.lastYear!.from >= '2025').toBe(true);
    });
});

describe('distributions (B204)', () => {
    // 24 months ending Dec 2026: monthly, 0.50 in 2025 and 0.55 in 2026, except no payment in Mar 2025 and 0.65 in Jun 2026
    const bars: { date: string; divCash: number }[] = [];
    for (let k = 0; k < 24; k++) {
        const y = 2025 + Math.floor(k / 12);
        const m = (k % 12) + 1;
        if (y === 2025 && m === 3) continue;
        bars.push({ date: `${y}-${String(m).padStart(2, '0')}-20`, divCash: y === 2026 && m === 6 ? 0.65 : y === 2025 ? 0.5 : 0.55 });
    }
    bars.push({ date: '2024-12-20', divCash: 9 }); // outside the window
    it('months paid, min / max / median, CV, year-on-year change, frequency', () => {
        const d = distributionsOf(bars, '2026-12-31');
        expect(d.paidMonths).toBe(23);
        expect(d.payments).toBe(23);
        expect([d.min, d.max, d.median]).toEqual([0.5, 0.65, 0.55]);
        const xs = bars.filter((b) => b.date >= '2025').map((b) => b.divCash);
        const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
        const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length - 1));
        expect(d.cv).toBeCloseTo(sd / mean, 12);
        expect(d.last12).toBeCloseTo(0.55 * 11 + 0.65, 12);
        expect(d.prev12).toBeCloseTo(0.5 * 11, 12);
        expect(d.yoyPct).toBeCloseTo(((0.55 * 11 + 0.65) / 5.5 - 1) * 100, 10);
        expect(d.frequency).toBe('monthly');
    });
    it('quarterly and none', () => {
        expect(distributionsOf([3, 6, 9, 12].map((m) => ({ date: `2026-${String(m).padStart(2, '0')}-15`, divCash: 0.3 })), '2026-12-31').frequency).toBe('quarterly');
        expect(distributionsOf([], '2026-12-31')).toMatchObject({ frequency: 'none', payments: 0, min: null, cv: null, yoyPct: null });
    });
});

describe('facts only (B206)', () => {
    it('no score, rating or recommendation in the card or its texts', () => {
        const banned = /推荐|评分|评级|分数|打分|建议|应该|值得|score|rating|recommend|should|worth/i;
        for (const lang of ['zh', 'en']) {
            const m = JSON.parse(read(`messages/${lang}.json`)).EtfPreCheck as Record<string, unknown>;
            const texts: [string, string][] = Object.entries(m).flatMap(([k, v]): [string, string][] => (typeof v === 'string' ? [[k, v]] : Object.entries(v as Record<string, string>)));
            for (const [k, v] of texts) {
                // the sentences that say there is no score and no recommendation may name them
                if (['info', 'factsOnly'].includes(k)) continue;
                expect(v, k).not.toMatch(banned);
            }
            expect(m.factsOnly).toBeTruthy();
        }
        const card = read('components/etf/EtfPreCheckCard.tsx').replace(/\/\/.*$/gm, '');
        expect(card).not.toMatch(/score|rating|disabled=/i);
        // the policy form's save button does not depend on the check
        const form = read('components/profile/PolicyCard.tsx');
        expect(form).toContain('const canReview = changed && !checking && !pending && weightSum === FULL_WEIGHT && reason.trim().length >= 3;');
        expect(form).toContain('disabled={!canReview}');
        expect(form).toContain('if (!canReview) return;');
    });
    it('the result type carries no score field', () => {
        const r = etfPreCheck({ symbol: 'X', bars: [], withholding: 0.3, holdings: null, basket: {}, reference: null, expenseRatio: 0.68, netAssets: 1e9 });
        expect(Object.keys(r).sort()).toEqual(['asOf', 'common', 'distMonths', 'distributions', 'drawdown', 'expenseRatio', 'netAssets', 'overlap', 'reference', 'referenceDrawdown', 'symbol', 'underwater', 'withholding']);
    });
});
