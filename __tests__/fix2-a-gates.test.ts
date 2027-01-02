import { describe, expect, it } from 'vitest';
import { contradictoryFill } from '@/lib/ledger/derive';
import { parseStatementPositions } from '@/lib/ledger/statement-input';
import { orderBudget } from '@/lib/order-budget';
import { ticketStatus, type Execution, type Ticket } from '@/lib/order-ticket';
import { buyDates } from '@/lib/nyse-calendar';

// PR #177 fix round, batch A (funds / server gates): B-1, B-9, B-10 (pure part),
// L6-10, L6-11, L3-6. Numbers are the report's, in cents.

describe('B-1 contradictory fill tolerance by source', () => {
    const fill = { qty: 19, price: 50, feesCents: 0, amountCents: -9500 };
    it('19 shares netting 95 contradicts for every source', () => {
        expect(contradictoryFill(fill, 'schwab_csv')).toBe(true);
        expect(contradictoryFill(fill, 'manual')).toBe(true);
        expect(contradictoryFill(fill, 'ibkr_flex')).toBe(true);
    });
    it('an IBKR net carrying taxes beyond qty x price is not a contradiction', () => {
        // expected -95000, net -95500: a $5 tax, inside the importer's own
        // max($1, 1%) band, must not pause ordering.
        expect(contradictoryFill({ ...fill, amountCents: -95500 }, 'ibkr_flex')).toBe(false);
        expect(contradictoryFill({ ...fill, amountCents: -95500 }, 'schwab_csv')).toBe(true);
    });
});

describe('L6-10 cash-only statement needs the explicit confirmation', () => {
    it('empty positions without cashOnly are rejected, not silently cash-only', () => {
        expect(parseStatementPositions([], false)).toBeNull();
        expect(parseStatementPositions([])).toBeNull();
        expect(parseStatementPositions([], true)).toEqual([]);
    });
    it('quantities are plain decimals with a sane cap', () => {
        expect(parseStatementPositions([{ symbol: 'QQQI', qty: '1e3' }])).toBeNull();
        expect(parseStatementPositions([{ symbol: 'QQQI', qty: '0x10' }])).toBeNull();
        expect(parseStatementPositions([{ symbol: 'QQQI', qty: '10000000000' }])).toBeNull();
        expect(parseStatementPositions([{ symbol: 'QQQI', qty: '3.5' }])).toEqual([{ symbol: 'QQQI', qty: 3.5 }]);
        expect(parseStatementPositions([{ symbol: 'QQQI', qty: '0' }])).toEqual([{ symbol: 'QQQI', qty: 0 }]);
    });
});

describe('L6-11 candidate amount never sums alternatives past the hold', () => {
    const ticket: Ticket = { date: '2026-12-14', symbol: 'QQQI', legs: [
        { limit: 5015, hundredths: 300, reserved: 15045, duration: 'Day', state: 'open', fills: [] },
    ] };
    const exec = (id: string, qty: number, spent: number): Execution =>
        ({ id, date: '2026-12-14', symbol: 'QQQI', price: 50, qty, spent });
    it('two either/or candidates report at most the reserved hold', () => {
        const s = ticketStatus(ticket, [exec('a', 3, 15000), exec('b', 3, 15000)]);
        expect(s.candidates).toHaveLength(2);
        expect(s.candidateCents).toBeLessThanOrEqual(s.held);
        expect(s.candidateCents).toBe(15045);
    });
    it('a fill too big to ever link to the leg is not a candidate', () => {
        const s = ticketStatus(ticket, [exec('a', 4, 20000)]);
        expect(s.candidates).toEqual([]);
        expect(s.candidateCents).toBe(0);
        expect(s.status).toBe('waiting');
    });
    it('a dollar leg rejects a candidate whose principal exceeds the reserve', () => {
        const dollar: Ticket = { date: '2026-12-14', symbol: 'QQQI', legs: [
            { limit: 5015, hundredths: null, reserved: 10000, duration: 'Day', state: 'open', fills: [] },
        ] };
        expect(ticketStatus(dollar, [exec('a', 3, 15000)]).candidates).toEqual([]);
        expect(ticketStatus(dollar, [exec('a', 1.5, 7500)]).candidateCents).toBe(7500);
    });
});

describe('B-9 merged boundary order filling late (GTC leg)', () => {
    const jan = buyDates(2027, 1), feb = buyDates(2027, 2);
    const prev = jan.slice(0, -1).map(date => ({ date, spent: 18000, symbol: 'QQQI' }));
    const base = {
        cycle: { key: '2027-02', year: 2027, month: 2, dates: feb, next: feb[0] },
        monthly: () => 100000, override: () => null, cap: 5025,
        closed: new Set<string>(), funding: [], choices: { '2027-02-08': 'merge' as const }, ladder: false,
    };
    const ledger = (buys: typeof prev, placed: { date: string; symbol: string; carry: number; ladder: boolean }[],
        asOf: string, cashCents: number) => ({
        cashCents, importState: { state: 'ok' as const, days: 0 }, reservations: {},
        activity: { asOf, from: '2027-01-01', buys, placed },
    });
    it('a Wednesday fill of the Tuesday merged order keeps the carry, counted once', () => {
        const first = orderBudget({ ...base, ledger: ledger(prev, [], feb[0], 200000) });
        expect(first.carry).toBeGreaterThan(0);
        // Marked on d1 (Tue 2027-02-09), GTC leg fills Wed 2027-02-10.
        const late = orderBudget({ ...base, ledger: ledger(
            [...prev, { date: '2027-02-10', spent: first.amount, symbol: 'QQQI' }],
            [{ date: feb[0], symbol: 'QQQI', carry: first.carry, ladder: true }],
            '2027-02-10', 200000 - first.amount) });
        expect(late.carry).toBe(first.carry);
        expect(late.spent).toBe(first.amount - first.carry);
        expect(late.done).toBe(true);
        expect(late.amount).toBe(0);
    });
    it('a different symbol filling that week is not the merged order', () => {
        const first = orderBudget({ ...base, ledger: ledger(prev, [], feb[0], 200000) });
        const other = orderBudget({ ...base, ledger: ledger(
            [...prev, { date: '2027-02-10', spent: first.amount, symbol: 'SCHD' }],
            [{ date: feb[0], symbol: 'QQQI', carry: first.carry, ladder: true }],
            '2027-02-10', 200000 - first.amount) });
        // Conservative C-04: the week is spent by the other buy, carry not credited to it.
        expect(other.carry).toBe(0);
    });
});

describe('L3-6 posted-but-unlinked fill: conservative amount, honest interval', () => {
    const dates = ['2027-01-11', '2027-01-19', '2027-01-25', '2027-02-01', '2027-02-08'];
    it('available stays conservative and availableMax shows the link release', () => {
        const b = orderBudget({
            cycle: { key: '2027-01', year: 2027, month: 1, dates, next: dates[1] },
            monthly: () => 100000, override: () => null, cap: 5025,
            closed: new Set<string>(), funding: [], choices: {}, ladder: false,
            ledger: {
                cashCents: 85300, importState: { state: 'ok', days: 0 },
                reservations: { [dates[0]]: 15075 },
                unlinkedCents: { [dates[0]]: 14700 },
                activity: { asOf: dates[1], from: '2027-01-01',
                    buys: [{ date: dates[0], spent: 14700, symbol: 'QQQI' }],
                    placed: [{ date: dates[0], symbol: 'QQQI', carry: 0, ladder: false }] },
            },
        });
        // Report numbers: spent 147 and the full 150.75 hold both deducted.
        expect(b.available).toBe(70225);
        expect(b.amount).toBe(17556);
        // Linking the posted fill releases at most the 147 already spent.
        expect(b.unlinked).toBe(14700);
        expect(b.availableMax).toBe(84925);
    });
});
