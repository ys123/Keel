import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { parseSchwabCsv } from '@/lib/ledger/schwab-csv';
import { deriveHoldings } from '@/lib/ledger/derive';
import { valueLedger, isWithholding, type ValueEntry } from '@/lib/ledger/value';

const SAMPLE = readFileSync(`${__dirname}/fixtures/schwab-history-synthetic.csv`, 'utf8');
const sampleRows = () => {
    const r = parseSchwabCsv(SAMPLE);
    if (!r.ok) throw new Error(r.reason);
    return r.rows;
};

const buy = (date: string, symbol: string, qty: number, amountCents: number): ValueEntry =>
    ({ kind: 'fill', postedDate: date, effectiveDate: date, symbol, qty, amountCents: -amountCents, action: 'Buy' });
const sell = (date: string, symbol: string, qty: number, amountCents: number): ValueEntry =>
    ({ kind: 'fill', postedDate: date, effectiveDate: date, symbol, qty: -qty, amountCents, action: 'Sell' });
const flow = (date: string, type: string, action: string, amountCents: number, symbol = ''): ValueEntry =>
    ({ kind: 'cash_flow', postedDate: date, effectiveDate: date, type, action, symbol, amountCents });

describe('total return (A6)', () => {
    // Worked by hand: buy 10 QQQI for $500.00 (+$0.50 fee), sell 4 at $52.00, a $5.00 distribution on the ex-date
    // with $1.50 NRA withholding, and today's close $49.00 (the price fell on the ex-date).
    //   cost of the 4 sold = 50050 × 4/10 = 20020 → realized = 20800 − 20020 = 780
    //   6 left, cost 30030, worth 6 × 49.00 = 29400 → unrealized = −630
    //   distributions net = 500 − 150 = 350
    //   total return = −630 + 780 + 350 = 500 cents; bought = 50050 → 500 / 50050
    const entries = [
        buy('2026-12-10', 'QQQI', 10, 50050),
        flow('2026-12-17', 'distribution', 'Qualified Dividend', 500, 'QQQI'),
        flow('2026-12-17', 'other', 'NRA Tax Adj', -150, 'QQQI'),
        sell('2026-12-20', 'QQQI', 4, 20800),
    ];

    it('adds price, sales and distributions after withholding', () => {
        const v = valueLedger(entries, { QQQI: 49 });
        const q = v.positions[0];
        expect(q.realizedCents).toBe(780);
        expect(q.unrealizedCents).toBe(-630);
        expect(q.distributionsNetCents).toBe(350);
        expect(q.boughtCents).toBe(50050);
        expect(q.totalReturnCents).toBe(500);
        expect(q.totalReturnPct).toBeCloseTo(500 / 50050, 12);
        expect(v.totals.totalReturnCents).toBe(500);
        expect(v.totals.boughtCents).toBe(50050);
        expect(v.totals.totalReturnPct).toBeCloseTo(500 / 50050, 12);
    });

    it('is unknown without a price, for the symbol and the total', () => {
        const v = valueLedger(entries, {});
        expect(v.positions[0].totalReturnCents).toBeNull();
        expect(v.totals.totalReturnCents).toBeNull();
    });
});

describe('valueLedger', () => {
    it('values the synthetic Schwab export (QQQI 11.77, cash $6.54)', () => {
        const v = valueLedger(sampleRows(), { QQQI: 50 });
        const q = v.positions[0];
        expect(q.symbol).toBe('QQQI');
        expect(q.qty).toBe(11.77);
        expect(q.costCents).toBe(41250 + 17322);
        expect(q.marketValueCents).toBe(58850);         // 11.77 × $50.00
        expect(q.unrealizedCents).toBe(58850 - 58572);
        expect(q.distributionsGrossCents).toBe(120);
        expect(q.withholdingCents).toBe(-36);           // NRA Tax Adj
        expect(q.distributionsNetCents).toBe(84);
        expect(v.cashCents).toBe(654);
        expect(v.depositsCents).toBe(59015 + 127);
        expect(v.totals.accountValueCents).toBe(58850 + 654);
        expect(v.totals.totalGainCents).toBe(58850 + 654 - 59142);
        expect(v.missingPrices).toEqual([]);
    });

    it('keeps cash identical to deriveHoldings', () => {
        const rows = sampleRows();
        expect(valueLedger(rows, {}).cashCents).toBe(deriveHoldings(rows).cashCents);
    });

    it('takes average cost out on a sell and books the realized gain', () => {
        const v = valueLedger([
            buy('2026-01-02', 'SCHD', 10, 25000),
            buy('2026-02-02', 'SCHD', 10, 27000),
            sell('2026-03-02', 'SCHD', 5, 14000),
        ], { SCHD: 28 });
        const s = v.positions[0];
        expect(s.qty).toBe(15);
        expect(s.costCents).toBe(52000 - 13000);         // avg $26.00 × 5 out
        expect(s.realizedCents).toBe(14000 - 13000);
        expect(s.marketValueCents).toBe(42000);
        expect(s.unrealizedCents).toBe(42000 - 39000);
        expect(s.unrealizedPct).toBeCloseTo(3000 / 39000);
    });

    it('keeps a closed position for its realized gain and distributions, with no price needed', () => {
        const v = valueLedger([
            buy('2026-01-02', 'JEPI', 2, 11000),
            flow('2026-01-20', 'distribution', 'Non-Qualified Div', 80, 'JEPI'),
            sell('2026-02-02', 'JEPI', 2, 11500),
        ], {});
        expect(v.missingPrices).toEqual([]);
        expect(v.positions).toMatchObject([{ symbol: 'JEPI', qty: 0, costCents: 0, marketValueCents: 0, realizedCents: 500, distributionsNetCents: 80 }]);
        expect(v.totals.marketValueCents).toBe(0);
    });

    it('leaves value blank, not zero, when a held symbol has no price', () => {
        const v = valueLedger([buy('2026-01-02', 'DIVO', 1, 4000), buy('2026-01-02', 'SCHD', 1, 2700)], { SCHD: 28 });
        expect(v.missingPrices).toEqual(['DIVO']);
        expect(v.positions.find((p) => p.symbol === 'DIVO')?.marketValueCents).toBeNull();
        expect(v.totals.marketValueCents).toBeNull();
        expect(v.totals.totalGainCents).toBeNull();
        expect(v.totals.costCents).toBe(6700);
    });

    it('nets a withholding refund and ignores other "other" movements', () => {
        const v = valueLedger([
            buy('2026-01-02', 'QQQI', 1, 5000),
            flow('2026-01-20', 'distribution', 'Non-Qualified Div', 100, 'QQQI'),
            flow('2026-01-20', 'other', 'NRA Tax Adj', -30, 'QQQI'),
            flow('2026-03-01', 'other', 'NRA Tax Adj', 10, 'QQQI'),
            flow('2026-03-02', 'other', 'Service Fee', -500),
        ], { QQQI: 50 });
        expect(v.positions[0]).toMatchObject({ distributionsGrossCents: 100, withholdingCents: -20, distributionsNetCents: 80 });
        expect(v.totals.withholdingCents).toBe(-20);
    });

    it('recognises withholding Actions', () => {
        expect(isWithholding('NRA Tax Adj')).toBe(true);
        expect(isWithholding('Foreign Tax Paid')).toBe(true);
        expect(isWithholding('Non-Qualified Div')).toBe(false);
        expect(isWithholding('Buy')).toBe(false);
    });

    it('cost + unrealized = market value, and cash = Σ amounts, for any buys and sells', () => {
        const trade = fc.record({ day: fc.integer({ min: 1, max: 28 }), qty: fc.integer({ min: 1, max: 5000 }).map((n) => n / 100), cents: fc.integer({ min: 1, max: 1_000_000 }), sell: fc.boolean() });
        fc.assert(fc.property(fc.array(trade, { maxLength: 30 }), fc.integer({ min: 1, max: 50000 }), (trades, priceCents) => {
            let held = 0;
            const entries: ValueEntry[] = [];
            for (const t of trades) {
                const date = `2026-01-${String(t.day).padStart(2, '0')}`;
                entries.push(t.sell ? sell(date, 'X', t.qty, t.cents) : buy(date, 'X', t.qty, t.cents));
            }
            const v = valueLedger(entries, { X: priceCents / 100 });
            expect(v.cashCents).toBe(entries.reduce((s, e) => s + e.amountCents, 0));
            for (const p of v.positions) {
                held = p.qty;
                expect(p.qty).toBeCloseTo(entries.reduce((s, e) => s + (e.qty ?? 0), 0), 6);
                expect(p.costCents).toBeGreaterThanOrEqual(0);
                expect(Number.isInteger(p.costCents) && Number.isInteger(p.realizedCents)).toBe(true);
                expect((p.costCents) + (p.unrealizedCents ?? 0)).toBe(p.marketValueCents);
                if (held === 0) expect(p.costCents).toBe(0);
            }
        }));
    });
});
