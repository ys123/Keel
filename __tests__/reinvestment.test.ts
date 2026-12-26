import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { parseSchwabCsv } from '@/lib/ledger/schwab-csv';
import { parseFlexXml } from '@/lib/ibkr/parse';
import { deriveHoldings, newRows } from '@/lib/ledger/derive';
import { valueLedger } from '@/lib/ledger/value';
import { dividendCashCredit, hasDripCode, reinvestmentMode } from '@/lib/ledger/reinvestment';
import { dividendCredit, orderBudget, type BudgetActivity, type BudgetLedger } from '@/lib/order-budget';
import { capOf } from '@/lib/order-calc';
import { buyDates } from '@/lib/nyse-calendar';
import { annualReview, periodFlows } from '@/lib/review/annual';
import { cashEntries, fifoWaits } from '@/lib/review/cycle';
import { isOffPlanFill } from '@/lib/behavior';

const header = 'Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount';
const csv = [header,
    '12/01/2026,Wire Received,,Deposit,,,,1000',
    '12/01/2026,Buy,QQQI,ETF,20,50,,-1000',
    '12/08/2026,Reinvest Dividend,QQQI,ETF,,,,100',
    '12/08/2026,NRA Tax Adj,QQQI,ETF,,,,-30',
    '12/08/2026,Reinvest Shares,QQQI,ETF,1.4,50,,-70',
].join('\n');

describe('real DRIP accounting', () => {
    it('books both Schwab legs, withholding, fractional shares and no extra external contribution', () => {
        const result = parseSchwabCsv(csv, { 'Reinvest Shares': 'other', 'Reinvest Dividend': 'deposit' });
        if (!result.ok) throw Error(result.reason);
        const rows = result.rows;
        expect(rows[2]).toMatchObject({ kind: 'cash_flow', type: 'distribution', amountCents: 10000 });
        expect(rows[4]).toMatchObject({ kind: 'fill', reinvestment: true, qty: 1.4, amountCents: -7000 });
        expect(deriveHoldings(rows)).toEqual({ positions: { QQQI: 21.4 }, cashCents: 0 });
        const value = valueLedger(rows, { QQQI: 50 });
        expect(value.depositsCents).toBe(100000);
        expect(value.totals).toMatchObject({ totalGainCents: 7000, totalReturnCents: 7000, distributionsNetCents: 7000 });
        expect(newRows(new Set(rows.map(r => r.sourceRef)), rows)).toEqual([]);
        const entries = rows.map(r => ({ ...r, date: r.effectiveDate }));
        expect(periodFlows(entries, null, '2026-12-22', null, 107000)).toEqual([{ date: '2026-12-01', cents: -100000 }, { date: '2026-12-22', cents: 107000 }]);
        expect(annualReview({ entries, close: () => 50, today: '2026-12-23' }).years[0]).toMatchObject({ depositsCents: 100000, endValueCents: 107000, reinvestedCents: 7000, reinvestmentCount: 1, distributionsNetCents: 7000 });
        expect(fifoWaits(cashEntries(entries)).filter(w => w.kind === 'distribution')).toEqual([{ arrived: '2026-12-08', spent: '2026-12-08', days: 0, kind: 'distribution', amountCents: 7000 }]);
    });
    it('rejects malformed DRIP debits, disallows legacy action overrides and does not guess other actions', () => {
        for (const bad of [csv.replace('1.4,50,,-70', '1.4,50,,70'), csv.replace('1.4,50,,-70', '1.4,0,,-70'), csv.replace('Shares,QQQI', 'Shares,')]) {
            expect(parseSchwabCsv(bad)).toMatchObject({ ok: false, reason: 'bad-rows' });
        }
        expect(parseSchwabCsv(csv.replace('Reinvest Shares', 'Unknown Shares'))).toMatchObject({ ok: false, reason: 'unknown-actions' });
    });
    it('distinguishes IBKR explicit R from recurring investment and other note codes', () => {
        const trades = ['O;R', 'RI', 'Re', 'Rb', 'O', 'R'].map((notes, i) =>
            `<Trade tradeID="${i + 1}" symbol="QQQI" tradeDate="20261208" quantity="0.5" tradePrice="50" netCash="${i === 5 ? 25 : -25}" notes="${notes}" currency="USD" buySell="BUY" levelOfDetail="EXECUTION"/>`);
        const wrap = (rows: string[]) => `<FlexQueryResponse><FlexStatements><FlexStatement accountId="U1" toDate="20261222"><Trades>${rows.join('')}</Trades></FlexStatement></FlexStatements></FlexQueryResponse>`;
        const result = parseFlexXml(wrap(trades.slice(0, 5)));
        if (!result.ok) throw Error(result.reason);
        expect(result.rows).toHaveLength(5);
        expect(result.rows.map(r => r.kind === 'fill' && r.reinvestment === true)).toEqual([true, false, false, false, false]);
        expect(parseFlexXml(wrap(trades))).toEqual({ ok: false, reason: 'bad-reinvestment' });
        expect(parseFlexXml(wrap([trades[0].replace('quantity="0.5"', 'quantity="0"')]))).toEqual({ ok: false, reason: 'bad-reinvestment' });
        expect(parseFlexXml(wrap([trades[0].replace('netCash="-25"', 'netCash="bad"')]))).toEqual({ ok: false, reason: 'bad-reinvestment' });
        expect(hasDripCode('O,R', 'RI')).toBe(true);
        expect(hasDripCode('RI', 'Rb', 'Re')).toBe(false);
    });
    it('does not count an explicit reinvestment as off-plan, but does not exempt a sale', () => {
        const f = { id: 'id', date: '2026-12-01', symbol: 'SCHD', qty: .2, reinvestment: true };
        expect(isOffPlanFill(f, [], ['QQQI'])).toBe(false);
        expect(isOffPlanFill({ ...f, reinvestment: false }, [], ['QQQI'])).toBe(true);
        expect(isOffPlanFill({ ...f, qty: -1 }, [], ['QQQI'])).toBe(true);
    });
});

const dates = buyDates(2026, 12);
function input(mode: BudgetLedger['reinvestmentMode'], cash = 87000, dividend = 7000, reinvested = 0) {
    const activity: BudgetActivity = { from: '2026-11-01', asOf: dates[1],
        buys: [{ date: dates[0], symbol: 'QQQI', spent: 20000 }], placed: [],
        dividendCredits: [{ date: dates[1], amount: dividend }],
        reinvestments: reinvested ? [{ date: dates[1], spent: reinvested }] : [] };
    const ledger: BudgetLedger = { cashCents: cash, importState: { state: 'ok', days: 0 }, activity, reinvestmentMode: mode };
    return { cycle: { key: '2026-12', year: 2026, month: 12, dates, next: dates[1] },
        monthly: () => 100000, override: () => null, cap: capOf(5000, .005), closed: new Set<string>(), choices: {}, funding: [], ledger, ladder: false };
}

describe('dividends cannot create cash or double count principal', () => {
    it('retains cash by default, adds actual net distributions in DCA, reserves them for broker DRIP', () => {
        expect(reinvestmentMode(undefined)).toBe('cash');
        expect(reinvestmentMode('constructor')).toBe('cash');
        expect(orderBudget(input('cash'))).toMatchObject({ amount: 20000, dividendCredit: 0, dividendReserve: 0 });
        expect(orderBudget(input('dca'))).toMatchObject({ amount: 21750, dividendCredit: 7000, dividendReserve: 0 });
        expect(orderBudget(input('drip'))).toMatchObject({ amount: 20000, dividendCredit: 0, dividendReserve: 7000 });
        expect(orderBudget(input('drip', 50000))).toMatchObject({ available: 43000, amount: 10750 });
    });
    it('does not count DRIP on a plan date as done or spending principal', () => {
        for (const mode of ['cash', 'dca', 'drip'] as const) {
            expect(orderBudget(input(mode, 80000, 7000, 7000))).toMatchObject({ done: false, spent: 20000, amount: 20000, dividendCredit: 0, dividendReserve: 0 });
        }
    });
    it('rejects future and prior-cycle dividends, signed debit offsets, stale and missing import data', () => {
        const x = input('dca');
        x.ledger.activity!.dividendCredits!.push({ date: dates[2], amount: 99000 }, { date: '2026-11-01', amount: 99000 }, { date: dates[1], amount: -2000 });
        expect(orderBudget(x).dividendCredit).toBe(5000);
        expect(orderBudget({ ...x, ledger: { ...x.ledger, importState: { state: 'stale', days: 36 } } })).toMatchObject({ amount: 0, dividendCredit: 0 });
        expect(orderBudget({ ...x, ledger: { ...x.ledger, importState: { state: 'never', days: null } } })).toMatchObject({ dividendCredit: 0, rolling: false });
        expect(dividendCashCredit({ type: 'deposit', amountCents: 9000 })).toBe(0);
        expect(dividendCashCredit({ type: 'other', action: 'NRA Tax Adj', symbol: 'QQQI', amountCents: -3000 })).toBe(-3000);
        expect(dividendCashCredit({ type: 'other', action: 'NRA Tax Adj', symbol: 'QQQI', amountCents: 300 })).toBe(300);
        expect(dividendCashCredit({ type: 'deposit', amountCents: -10000 }, 'dca')).toBe(-10000);
    });
    it('preserves principal, cash ceiling and nonnegative budget over randomized ledgers', () => {
        fc.assert(fc.property(fc.integer({ min: -20000, max: 200000 }), fc.integer({ min: -10000, max: 50000 }), fc.nat(50000), (cash, payout, debit) => {
            for (const mode of ['cash', 'dca', 'drip'] as const) {
                const b = orderBudget(input(mode, cash, payout, debit));
                expect(b.amount).toBeGreaterThanOrEqual(0);
                expect(b.available).toBeLessThanOrEqual(Math.max(0, cash));
                expect(b.available).toBeLessThanOrEqual(80000 + (mode === 'dca' ? Math.max(0, payout - debit) : 0));
                expect(b.spent).toBe(20000);
                expect(b.plan[dates[0]].amount).toBe(20000);
            }
        }), { numRuns: 500 });
    });
    it('aggregates 100k entries repeatedly without a superlinear scan', () => {
        const x = input('dca');
        x.ledger.activity!.dividendCredits = Array.from({ length: 100000 }, () => ({ date: dates[1], amount: 1 }));
        const start = performance.now();
        for (let i = 0; i < 20; i++) expect(dividendCredit(x.ledger.activity!, dates[0], dates[1])).toBe(100000);
        const elapsed = performance.now() - start;
        console.info('DRIP budget: 20 x 100,000 credits in %d ms', elapsed.toFixed(1));
        expect(elapsed).toBeLessThan(2000);
    });
});
