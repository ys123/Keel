import { it, expect } from 'vitest';
import { valueLedger, ledgerDay, sumTotals, type ValueEntry } from '@/lib/ledger/value';
import { buildView, type PortfolioInput } from '@/lib/ledger/dashboard-model';
import { dividendCashCredit } from '@/lib/ledger/reinvestment';
import { keptPayments } from '@/lib/review/withholding';
import { inPlanBasket, qualityRows, recomputedLimit } from '@/lib/review/fill-quality';
import { predictWeek, settleWeek } from '@/lib/shadow/simulate';
import { gapsFromBars, sessionReference } from '@/lib/order-calc';
import { referenceFromBars } from '@/lib/market/reference';
import { assessFreshness } from '@/lib/market/freshness';

const day = '2026-12-14';
const dates = { effectiveDate: day, postedDate: day };
const purchase: ValueEntry = { ...dates, kind: 'fill', action: 'Buy', symbol: 'XYZ', qty: 2, price: 25, amountCents: -5000 };
const transfer: ValueEntry = { ...purchase, action: 'TRANSFER IN', price: 10, qty: 5, amountCents: 0 };
const portfolio = (rows: ValueEntry[], prices: Record<string, number>, id = 'p'): PortfolioInput => ({
    id, index: 0, name: id, role: 'etf', source: 'manual',
    value: valueLedger(rows, prices), entries: rows.map((e, index) => ({ ...e, id: String(index) })),
    came: { kind: 'manual' }, check: 'notReconciled', history: [], reconcileHistory: [],
});
const view = (...list: PortfolioInput[]) => buildView({ key: null, source: null, name: 'All', list, closes: {},
    asOf: day, today: '2027-01-10', isStock: () => false, quality: [], nextEx: {} });

it('carries transfer cost into the denominator, with no trade or cash created on exit', () => {
    const out = { ...transfer, qty: -2, price: 15, action: 'TRANSFER OUT', effectiveDate: '2026-12-15' };
    const book = portfolio([transfer, out], { XYZ: 12 });
    expect(book.value.totals).toMatchObject({ boughtCents: 5000, totalGainCents: 1600, totalReturnCents: 1600, realizedCents: 0 });
    expect(view(book)).toMatchObject({ valueCents: 3600, investedCents: 2000, cashCents: 0, totalReturnPct: 32, holdingsCount: 1 });
});

it('never promotes missing cost or missing marks to known percentages in an aggregate', () => {
    const missing = portfolio([{ ...transfer, price: 0 }], { XYZ: 10 });
    const known = portfolio([purchase], { XYZ: 26 }, 'q');
    expect(view(missing, known).totalReturnPct).toBeNull();
    expect(sumTotals([sumTotals([missing.value.totals]), known.value.totals]).totalReturnPct).toBeNull();
    expect(view(known, portfolio([transfer], {}))).toMatchObject({ valueCents: null, holdingsCount: 2, totalReturnPct: null });
    expect(view()).toMatchObject({ cashCents: 0, holdings: [], totalReturnPct: null });
});

it('retains reinvested cost and treats cash paid with bonus shares as proceeds', () => {
    const reinvested = { ...purchase, qty: 1, reinvestment: true, amountCents: -2500 };
    const bonus = { ...purchase, qty: 1, action: 'CA BONUS', amountCents: 400 };
    const p = portfolio([purchase, reinvested, bonus], { XYZ: 25 });
    expect(p.value.totals).toMatchObject({ costCents: 7500, boughtCents: 7500, realizedCents: 400, totalReturnCents: 2900 });
    expect(view(p).recent.some(r => r.kind === 'reinvestment')).toBe(true);
});

it('matches distribution and tax by posting day and includes unassigned tax only at account level', () => {
    const cash = { kind: 'cash_flow' as const, effectiveDate: '2026-12-31', postedDate: '2027-01-04' };
    const div = { ...cash, amountCents: 500, action: 'Dividend', type: 'distribution', symbol: 'AAA' };
    const tax = { ...cash, amountCents: -50, action: 'Withholding Tax', type: 'other' };
    expect(ledgerDay(div)).toBe(ledgerDay(tax));
    const p = portfolio([div, tax], {});
    expect(dividendCashCredit(tax)).toBe(-50);
    expect(view(p).dividends.at(-1)).toEqual({ month: '2027-01', netCents: 450 });
    expect(view(p).dividendsNetCents).toBe(450);
    expect(p.value.positions[0].withholdingCents).toBe(0);
    expect(keptPayments([{ date: ledgerDay(div), kind: 'distribution', amountCents: 500 },
        { date: ledgerDay(tax), kind: 'withholding', amountCents: -50 }])[0].keep).toBe(0.9);
    expect(keptPayments([{ date: day, kind: 'distribution', amountCents: 50 },
        { date: '2026-12-15', kind: 'withholding', amountCents: 180 }])[0].keep).toBe(1);
});

const daily = (date: string, price: number) => ({ date, open: price, low: price, high: price, close: price });
const before = daily('2026-12-11', 120);
const current = { ...daily(day, 59), splitFactor: 2, divCash: 1 };
const later = [15, 16, 17, 18].map(d => daily('2026-12-' + d, 58));
const series = [before, current, ...later];
it('uses only confirmed adjustments for a prediction and applies a split exactly once', () => {
    const announcement = { day, split: 2, dividend: 1 };
    const morning = new Date(day + 'T14:00:00Z');
    const card = referenceFromBars('XYZ', [before], assessFreshness(before.date, morning), morning, announcement)!;
    const posted = predictWeek([before], day, undefined, announcement)!;
    expect(card.closeCents).toBe(5900);
    expect(recomputedLimit(series, day, 'etf')).toMatchObject({ P: 5900, L: posted.predictedLimit });
    expect(predictWeek(series, day)).toEqual(predictWeek([before], day));
    expect(settleWeek(series, day, posted)?.ruleFill).toBe(5900);
    expect(settleWeek(series, day)).toEqual(settleWeek(series, day, posted));
    expect(gapsFromBars([before, current])).toEqual([0]);
    expect(sessionReference(100, 0, 1)).toBe(0);
    expect(sessionReference(10, 1, 11)).toBe(0);
});

it('excludes out-of-basket and other-account trades from limit savings', () => {
    const fill = { id: '1', symbol: 'XYZ', account: 'etf', date: day, qty: 2, price: 58 };
    const rows = qualityRows([fill, { ...fill, id: '2', account: 'other' }, { ...fill, id: '3', symbol: 'ABC' }],
        { XYZ: series, ABC: series }, new Map(), () => 'etf', f => inPlanBasket(f, 'etf', [{ symbol: 'xyz' }], 'ABC'));
    expect(Object.fromEntries(rows.map(r => [r.id, r.savingsCents]))).toEqual({ 1: 200, 2: null, 3: null });
    expect(inPlanBasket(fill, 'etf', undefined, 'XYZ')).toBe(true);
});
