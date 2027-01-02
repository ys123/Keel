import { describe, expect, it } from 'vitest';
import { buyDates } from '@/lib/nyse-calendar';
import { orderBudget, type BudgetLedger } from '@/lib/order-budget';
import { capOf, orderFor } from '@/lib/order-calc';
import { contradictoryFill } from '@/lib/ledger/derive';
import { parseSchwabCsv } from '@/lib/ledger/schwab-csv';
import { selectedBrokerOrderIds } from '@/components/calculator/OrderTickets';

// G2: C-01 cross-cycle DRIP, C-02 contradictory fills, C-04 old GTC, C-20 broker order ids.
const dates = buyDates(2026, 12);
const prior = '2026-11-30'; // before this cycle, inside the activity window

function budget(mode: 'dca' | 'drip', where: 'prior' | 'cross' | 'current', reinvested = 7000) {
    // +100 distribution, -30 withholding, -reinvested DRIP. The same event,
    // attributed three ways. Monthly 160 on the last slot buys 3 at a 50.15 limit.
    const creditDate = where === 'current' ? dates[1] : prior;
    const spentDate = where === 'prior' ? prior : dates[1];
    const openingDividends = where === 'prior' ? 7000 - reinvested : where === 'cross' ? 7000 : 0;
    const ledger: BudgetLedger = {
        cashCents: 1_000_000, importState: { state: 'ok', days: 0 }, reinvestmentMode: mode,
        rolloverMode: 'all', cashReserveCents: 0,
        opening: { start: dates[0], principal: 0, dividends: openingDividends, other: 0 },
        activity: {
            from: '2026-11-01', asOf: dates.at(-1)!, buys: [], placed: [],
            dividendCredits: [{ date: creditDate, amount: 10000 }, { date: creditDate, amount: -3000 }],
            reinvestments: [{ date: spentDate, spent: reinvested }],
        },
    };
    return orderBudget({
        cycle: { key: '2026-12', year: 2026, month: 12, dates, next: dates.at(-1)! },
        monthly: () => 16000, override: () => null, cap: 3200, // every date is a live slot
        closed: new Set<string>(), choices: {}, funding: [], ledger, ladder: false, verified: true,
    });
}

describe('C-01 a dividend already reinvested is neither added nor reserved again', () => {
    it.each(['dca', 'drip'] as const)('%s: prior / cross / current attribution all buy 3 shares, no add, no reserve', (mode) => {
        for (const where of ['prior', 'cross', 'current'] as const) {
            const b = budget(mode, where);
            expect(b.dividendCredit, `${mode}/${where} credit`).toBe(0);
            expect(b.dividendReserve + b.priorDrip, `${mode}/${where} reserve`).toBe(0);
            expect(b.amount, `${mode}/${where} amount`).toBe(16000);
            const order = orderFor(b.amount, 5000, 'whole', .003);
            expect(order.ok && order.mode === 'whole' && order.n).toBe(3);
        }
    });
    it.each(['dca', 'drip'] as const)('%s: a partial reinvestment leaves 40 counted exactly once', (mode) => {
        for (const where of ['prior', 'cross', 'current'] as const) {
            const b = budget(mode, where, 3000);
            const counted = mode === 'dca' ? b.dividendCredit + b.rollover : b.dividendReserve + b.priorDrip;
            expect(counted, `${mode}/${where}`).toBe(4000);
            expect(b.amount, `${mode}/${where} amount`).toBe(mode === 'dca' ? 20000 : 16000);
        }
    });
});

describe('C-02 a fill whose quantity × price contradicts its net amount', () => {
    it('flags 19 × 50 booked as -95, accepts -950 and one-cent rounding', () => {
        expect(contradictoryFill({ qty: 19, price: 50, feesCents: 0, amountCents: -9500 })).toBe(true);
        expect(contradictoryFill({ qty: 19, price: 50, feesCents: 0, amountCents: -95000 })).toBe(false);
        expect(contradictoryFill({ qty: 19, price: 50, feesCents: 0, amountCents: -95001 })).toBe(false);
        expect(contradictoryFill({ qty: -19, price: 50, feesCents: 100, amountCents: 94900 })).toBe(false);
        expect(contradictoryFill({ qty: 1.4, price: 50, feesCents: 0, amountCents: -7000 })).toBe(false);
        expect(contradictoryFill({ qty: 5, price: 0, feesCents: 0, amountCents: 0 })).toBe(false); // share adjustment
    });
    it('the Schwab parser still books the stated Amount, never qty × price', () => {
        const csv = ['Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount',
            '12/14/2026,Buy,QQQI,ETF,19,50,,-95'].join('\n');
        const r = parseSchwabCsv(csv);
        expect(r.ok && r.rows[0]).toMatchObject({ qty: 19, price: 50, amountCents: -9500 });
        expect(r.ok && r.warnings).toHaveLength(1);
    });
});

describe('C-04 a buy later in the target week still blocks a second order that week', () => {
    it('an old GTC fill on Wednesday zeroes the Monday slot amount', () => {
        const wednesday = new Date(dates[1] + 'T00:00:00Z');
        wednesday.setUTCDate(wednesday.getUTCDate() + 2);
        const fillDate = wednesday.toISOString().slice(0, 10);
        const ledger: BudgetLedger = {
            cashCents: 1_000_000, importState: { state: 'ok', days: 0 },
            activity: { from: '2026-11-01', asOf: fillDate, placed: [],
                buys: [{ date: fillDate, symbol: 'QQQI', spent: 15000 }] },
        };
        const b = orderBudget({
            cycle: { key: '2026-12', year: 2026, month: 12, dates, next: dates[1] },
            monthly: () => 100000, override: () => null, cap: capOf(5000, .003),
            closed: new Set<string>(), choices: {}, funding: [], ledger, ladder: false, verified: true,
        });
        expect(b).toMatchObject({ done: true, amount: 0 });
    });
});

describe('C-20 broker order ids on reconciliation candidates', () => {
    const executions = [
        { id: 'a', brokerOrderId: '41' }, { id: 'b', brokerOrderId: '41' },
        { id: 'c', brokerOrderId: '42' }, { id: 'd' },
    ];
    it('same-order splits are one id; merging across ids is detectable; missing stays missing', () => {
        expect(selectedBrokerOrderIds(['a', 'b'], executions)).toEqual(['41']);
        expect(selectedBrokerOrderIds(['a', 'c'], executions)).toEqual(['41', '42']);
        expect(selectedBrokerOrderIds(['a', 'd'], executions)).toEqual(['41']);
        expect(selectedBrokerOrderIds([], executions)).toEqual([]);
    });
});
