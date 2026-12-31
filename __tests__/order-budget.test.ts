import { describe, expect, it } from 'vitest';
import { moneyProblem } from '@/components/calculator/Calculator';
import { buyDates } from '@/lib/nyse-calendar';
import { orderBudget, type BudgetActivity, type BudgetLedger } from '@/lib/order-budget';
import { capOf, ladderFor, orderFor } from '@/lib/order-calc';
import { buyInfoFor } from '@/lib/calendar/month';
import { countEtf } from '@/lib/overview/orders';
import { DEFAULT_POLICY } from '@/lib/policy';
import { DEFAULT_ORDER_SETTINGS } from '@/lib/order-settings';
import type { OrderGuide } from '@/lib/actions/order-settings.actions';

const dates = buyDates(2026, 12);
const closed = new Set<string>();
const buy = (date: string, spent: number, symbol = 'QQQI') => ({ date, spent, symbol });
const placed = (date: string, carry = 0, ladder = false) => ({ date, carry, ladder, symbol: 'QQQI' });
const inputs = (i: number, buys: BudgetActivity['buys'], placed: BudgetActivity['placed'] = [], cashCents: number | null = 200_000) => {
    const ledger: BudgetLedger = { activity: { asOf: dates[i], from: '2026-11-01', buys, placed },
        cashCents, importState: { state: 'ok', days: 1 } };
    return { cycle: { key: '2026-12', year: 2026, month: 12, dates, next: dates[i] },
        monthly: () => 100_000, override: () => null, cap: capOf(5000, .005), closed, choices: {}, funding: [], ledger, ladder: false };
};

describe('rolling ETF principal, cents', () => {
    it('keeps the input within the same nine whole digits accepted by saved order settings', () => {
        expect(moneyProblem('999999999.99')).toBeNull();
        expect(moneyProblem('1000000000')).toBe('tooLarge');
        expect(moneyProblem('1000000000.00')).toBe('tooLarge');
        expect(moneyProblem('1e10')).toBe('notNumber');
    });
    it('turns a $150 first fill into $212.50 and four shares, including in the calendar', () => {
        const b = orderBudget(inputs(1, [buy(dates[0], 15_000)]));
        expect(b).toMatchObject({ spent: 15_000, available: 85_000, remaining: 4, amount: 21_250 });
        expect(orderFor(b.amount, 5000, 'whole', .005)).toMatchObject({ n: 4, reserved: 20_100 });
        expect(buyInfoFor(dates[1], closed, [], b.planFor)).toMatchObject({ amount: 21_250 });
        expect(b.plan[dates[0]].amount).toBe(20_000);
    });
    it('counts other symbols, partial and late debits once, never other cycles or future fills', () => {
        const b = orderBudget(inputs(2, [buy('2026-12-08', 1000), buy(dates[0], 10000), buy(dates[0], 5001),
            buy('2026-12-15', 20222, 'SCHD'), buy(dates[3], 1000)]));
        expect(b).toMatchObject({ spent: 35_223, amount: 21_592, held: 0 });
        expect(b.plan[dates[4]].amount).toBe(21_593);
    });
    it('uses all remaining principal on the last slot, never a dividend or sale credit', () => {
        const x = inputs(4, dates.slice(0, 4).map(d => buy(d, 15999)));
        expect(orderBudget(x).amount).toBe(36004);
        expect(orderBudget({ ...x, override: () => 36005 })).toMatchObject({ amount: 0, invalid: true });
        expect(orderBudget({ ...x, override: () => 33000 }).amount).toBe(33000);
        expect(orderBudget({ ...x, monthly: () => 50000 }).amount).toBe(0);
    });
    it('caps the available pool at ledger cash and never borrows', () => {
        for (const cash of [-100, 0, 1, 36_123, 300_000]) {
            const b = orderBudget(inputs(1, [buy(dates[0], 15_000)], [], cash));
            expect(b.amount).toBe(Math.floor(Math.max(0, Math.min(85_000, cash)) / 4));
        }
    });
    it('keeps the fixed fallback and respects stale imports', () => {
        const x = inputs(1, [buy(dates[0], 15000)]);
        expect(orderBudget({ ...x, ledger: null }).amount).toBe(20000);
        expect(orderBudget({ ...x, ledger: { ...x.ledger, cashCents: null } }).amount).toBe(20000);
        expect(orderBudget({ ...x, ledger: { ...x.ledger, importState: { state: 'never', days: null } } }).amount).toBe(20000);
        expect(orderBudget({ ...x, ledger: { ...x.ledger, importState: { state: 'stale', days: 36 } }, verified: true }).amount).toBe(0);
    });
    it('holds unreported weeks and allows release only after reconciliation', () => {
        const x = inputs(2, [buy(dates[0], 15000)]);
        expect(orderBudget(x)).toMatchObject({ amount: 21666, held: 20000 });
        expect(orderBudget({ ...x, verified: true })).toMatchObject({ amount: 28333, held: 0 });
        expect(orderBudget({ ...x, override: () => 50000 }).amount).toBe(0);
    });
    it('reserves a missing debit even when the account has less cash than the monthly plan', () => {
        const x = inputs(1, [], [], 25_000);
        expect(orderBudget(x)).toMatchObject({ available: 5_000, held: 20_000, amount: 1250 });
        expect(orderBudget({ ...x, verified: true })).toMatchObject({ available: 25000, amount: 6250 });
    });
    it('protects unfilled, changed symbol, ladder and already placed orders', () => {
        for (const x of [
            inputs(1, [], [placed(dates[0])]),
            inputs(1, [buy(dates[0], 10000, 'SCHD')], [placed(dates[0])]),
            inputs(1, [buy(dates[0], 10000)], [placed(dates[0], 0, true)]),
            { ...inputs(1, [buy(dates[0], 10000)]), ladder: true },
        ]) {
            expect(orderBudget(x)).toMatchObject({ pending: true, amount: 0 });
            expect(orderBudget({ ...x, verified: true }).amount).toBeGreaterThan(0);
        }
        expect(orderBudget({ ...inputs(0, [], [placed(dates[0])]), verified: true }).amount).toBe(0);
        expect(orderBudget(inputs(0, [buy(dates[0], 1000, 'SCHD')])).amount).toBe(0);
    });
    it('only divides across live slots for small budgets', () => {
        const x = { ...inputs(1, [buy(dates[0], 4800)]), monthly: () => 12000 };
        expect(orderBudget(x)).toMatchObject({ amount: 0, remaining: 1 });
        expect(orderBudget({ ...x, cycle: { ...x.cycle, next: dates[2] } }).amount).toBe(7200);
    });
    it('merges separately funded amounts and credits only recorded principal once', () => {
        const jan = buyDates(2027, 1), feb = buyDates(2027, 2);
        const prev = jan.slice(0, -1).map(d => buy(d, 18000));
        const setup = (i: number, carry: number) => {
            const x = inputs(0, i ? [...prev, buy(feb[0], 42000)] : prev, i ? [placed(feb[0], carry)] : []);
            x.ledger.activity!.asOf = feb[i];
            return { ...x, choices: { '2027-02-08': 'merge' as const },
                cycle: { key: '2027-02', year: 2027, month: 2, dates: feb, next: feb[i] } };
        };
        const first = orderBudget(setup(0, 0));
        expect(first.carry).toBe(100_000 - 18000 * prev.length);
        expect(first.amount).toBe(first.carry + Math.floor(100_000 / feb.length));
        const limited = setup(0, 0);
        limited.ledger.cashCents = first.carry + 10000;
        expect(orderBudget(limited).amount).toBe(first.carry + Math.floor(10000 / feb.length));
        expect(first.planFor('2027-01', jan)['2027-02-08'].amount).toBe(0);
        expect(orderBudget(setup(1, first.carry)).spent).toBe(42000 - first.carry);
        expect(orderBudget(setup(1, 0)).spent).toBe(42000);
    });
    it('the overview counts executable ladder legs at the same reallocated budget', () => {
        const x = inputs(1, [buy(dates[0], 5000)]);
        const policy = { ...DEFAULT_POLICY, orderType: 'ladder' as const };
        const settings = { ...DEFAULT_ORDER_SETTINGS, month: { '2026-12': '1000' }, manual: { QQQI: '45' } };
        const guide = x.ledger as OrderGuide;
        const count = (g: OrderGuide) => countEtf(x.cycle, settings, policy, [], {}, 'QQQI', null, g);
        expect(count(guide)).toBe(0); // GTC reconciliation is required
        expect(count({ ...guide, failed: true })).toBe(0);
        expect(count({ ...guide, noPortfolio: true })).toBe(0);
        expect(countEtf(x.cycle, settings, DEFAULT_POLICY, [], {}, 'QQQI', null, guide)).toBe(1);
    });
    it('both modes and ladder legs fit the budget across many prices and fills', () => {
        for (let j = 0; j < 1000; j++) {
            const spent = 1 + (j * 17011) % 101000;
            const cash = (j * 3877) % 120000;
            const price = 500 + j * 7;
            const b = orderBudget({ ...inputs(1, [buy(dates[0], spent)], [], cash), cap: capOf(price, .012) });
            const pool = Object.values(b.plan).slice(1).reduce((s, p) => s + p.amount, 0);
            expect(pool).toBe(Math.max(0, Math.min(cash, 100000 - spent)));
            for (const mode of ['whole', 'frac'] as const) {
                const o = orderFor(b.amount, price, mode, .012);
                if (o.ok) expect(o.reserved).toBeLessThanOrEqual(b.amount);
                const reserved = ladderFor(b.amount, price, mode, .012).legs.reduce((n, leg) => n + (leg.ok ? leg.reserved : 0), 0);
                expect(reserved).toBeLessThanOrEqual(b.amount);
            }
        }
    });
});

describe('optional ETF cash rollover', () => {
    function setup() {
        const x = inputs(3, [buy(dates[0], 18000), buy(dates[1], 22000), buy(dates[2], 20000)], [], 42101);
        x.ledger.opening = { start: dates[0], principal: 400, dividends: 701, other: 1000 };
        x.ledger.rolloverMode = 'all';
        return x;
    }
    it('keeps the original monthly schedule and divides remaining cents only once', () => {
        const x = setup();
        for (const mode of ['off', 'principal', 'all'] as const) {
            x.ledger.rolloverMode = mode;
            const rollover = mode === 'all' ? 2101 : mode === 'principal' ? 400 : 0;
            const b = orderBudget(x);
            expect(b).toMatchObject({ rollover, available: 40000 + rollover, amount: Math.floor((40000 + rollover) / 2) });
            expect(b.plan[dates[0]].amount).toBe(20000);
            expect(b.plan[dates[4]].amount + b.amount).toBe(b.available);
            expect(orderBudget(x).amount).toBe(b.amount);
        }
    });
    it('protects the reserve, even on a manual final buy, and will not spend unconfirmed cash', () => {
        const x = setup();
        x.ledger.cashReserveCents = 101;
        expect(orderBudget(x)).toMatchObject({ available: 42000, amount: 21000 });
        x.cycle.next = dates[4];
        x.ledger.activity!.buys.push(buy(dates[3], 21000));
        x.ledger.cashCents = 21101;
        expect(orderBudget({ ...x, override: () => 21001 })).toMatchObject({ invalid: true, amount: 0 });
        expect(orderBudget({ ...x, override: () => 21000 }).amount).toBe(21000);
        x.ledger.cashReserveCents = 25000;
        expect(orderBudget(x).amount).toBe(0);
        x.ledger.cashReserveCents = 0;
        for (const bad of [{ cashCents: null }, { opening: undefined }, { cashReserveCents: -1 },
            { importState: { state: 'never' as const, days: null } }, { importState: { state: 'stale' as const, days: 36 } }]) {
            expect(orderBudget({ ...x, ledger: { ...x.ledger, ...bad }, verified: true })).toMatchObject({ unavailable: true, amount: 0 });
        }
        expect(orderBudget({ ...x, monthly: () => 0 }).amount).toBe(0);
    });
    it('does not reuse DRIP cash, include unrelated current inflows, or count DCA credits twice', () => {
        const x = setup();
        x.ledger.cashCents = 100000;
        x.ledger.activity!.dividendCredits = [{ date: dates[1], amount: 900 }];
        x.ledger.activity!.reinvestments = [{ date: dates[2], spent: 400 }];
        x.ledger.reinvestmentMode = 'drip';
        expect(orderBudget(x)).toMatchObject({ available: 41400, priorDrip: 701, dividendReserve: 500 });
        x.ledger.reinvestmentMode = 'dca';
        expect(orderBudget(x)).toMatchObject({ available: 42601, dividendCredit: 500 });
    });
    it('releases prior DRIP reserves when shares post in the new cycle', () => {
        const x = setup();
        x.ledger.reinvestmentMode = 'drip';
        x.ledger.activity!.reinvestments = [{ date: dates[0], spent: 701 }];
        x.ledger.cashCents = 41400;
        expect(orderBudget(x)).toMatchObject({ available: 41400, priorDrip: 0, dividendReserve: 0 });
    });
    it('never exceeds remaining cash in randomized reserve and spend combinations', () => {
        for (let i = 1; i <= 500; i++) {
            const x = setup();
            x.ledger.cashCents = (i * 377) % 90000;
            x.ledger.cashReserveCents = (i * 127) % 30000;
            x.ledger.activity!.buys[2].spent = (i * 277) % 75000;
            const b = orderBudget(x);
            expect(b.available).toBe(Math.max(0, Math.min(x.ledger.cashCents - x.ledger.cashReserveCents, 102101 - b.spent)));
            expect(b.amount + b.plan[dates[4]].amount).toBe(b.available);
        }
    });
    it('requires reconciliation of prior-cycle placements, and never overrides an existing order', () => {
        const x = setup();
        x.ledger.activity!.placed.push(placed('2026-11-25'));
        expect(orderBudget(x)).toMatchObject({ pending: true, amount: 0 });
        expect(orderBudget({ ...x, verified: true }).amount).toBe(21050);
        x.ledger.activity!.placed.push(placed(dates[3]));
        expect(orderBudget({ ...x, verified: true }).amount).toBe(0);
    });
    it('subtracts a merged order once from opening cash both before and after its fill', () => {
        const jan = buyDates(2027, 1), feb = buyDates(2027, 2);
        const x = inputs(0, jan.slice(0, -1).map(d => buy(d, 18000)));
        x.ledger.opening = { start: feb[0], principal: 30000, dividends: 0, other: 0 };
        x.ledger.rolloverMode = 'all';
        x.ledger.cashCents = 130000;
        const calc = (i: number) => {
            x.ledger.activity!.asOf = feb[i];
            return orderBudget({ ...x, choices: { '2027-02-08': 'merge' }, cycle: { key: '2027-02', year: 2027, month: 2, dates: feb, next: feb[i] } });
        };
        const first = calc(0);
        expect(first.carry).toBeGreaterThan(0);
        expect(first.available + first.carry).toBe(130000);
        x.ledger.activity!.placed.push(placed(feb[0], first.carry));
        x.ledger.activity!.buys.push(buy(feb[0], first.amount));
        x.ledger.cashCents -= first.amount;
        expect(calc(1).available).toBe(130000 - first.amount);
    });
});

describe('pinned order reservations', () => {
    it('withholds outstanding orders once against each pool even after manual verification', () => {
        const x = inputs(1, [buy(dates[0], 9500)], [placed(dates[0], 0, true)], 81000);
        x.ledger.reservations = { [dates[0]]: 10000 };
        expect(orderBudget({ ...x, verified: true })).toMatchObject({ available: 71000, reservedOrders: 10000, held: 0 });
        x.ledger.cashCents = 200000;
        expect(orderBudget(x)).toMatchObject({ available: 80500, held: 0, pending: false });
        x.ledger.reservations[dates[0]] = 0;
        expect(orderBudget(x).available).toBe(90500);
    });

    it('preserves GTC holds across cycles and fails closed on an unknown cash balance', () => {
        const x = inputs(0, [], [], 42000);
        x.ledger.reservations = { '2026-11-09': 14000 };
        expect(orderBudget(x)).toMatchObject({ available: 28000, reservedOrders: 14000 });
        x.ledger.cashCents = null;
        expect(orderBudget(x).amount).toBe(0);
    });
});
