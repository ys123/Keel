import { describe, expect, it } from 'vitest';
import { legBalance, type Execution, type Ticket } from '@/lib/order-ticket';
import { totalProductCents } from '@/lib/ledger/money';

// C-03: a $150.03 amount order filled as two 1.5-share executions at 50.01
// has principal exactly 150.03, but rounding each fill to cents first
// (75.015 -> 75.02 twice) made it 150.04 and the link was refused.
const ticket: Ticket = {
    date: '2027-01-11', symbol: 'QQQI',
    legs: [{ duration: 'Day', limit: 5100, hundredths: null, reserved: 15003, state: 'open', fills: [] }],
};
const fill = (id: string, qty: number, price: number, spent: number): Execution =>
    ({ id, date: '2027-01-11', symbol: 'QQQI', qty, price, spent });
const linked = (fills: Execution[]) =>
    legBalance(ticket, { ...ticket.legs[0], fills: fills.map(f => f.id) }, fills);

describe('amount-order principal across split fills (C-03)', () => {
    it('sums exact decimal principal and rounds once', () => {
        expect(totalProductCents([[1.5, 50.01], [1.5, 50.01]])).toBe(15003);
        expect(totalProductCents([[3, 50.01]])).toBe(15003);
        expect(totalProductCents([[1.5, 50.01]])).toBe(7502); // one fill: half cent rounds up, as before
        expect(totalProductCents([])).toBe(0);
    });

    it('links the split fills and releases the whole reservation', () => {
        const a = fill('a', 1.5, 50.01, 7501);
        const b = fill('b', 1.5, 50.01, 7502);
        for (const fills of [[a, b], [b, a]]) {
            expect(linked(fills)).toMatchObject({ invalid: false, held: 0, filled: true, spent: 15003 });
        }
        expect(linked([fill('c', 3, 50.01, 15003)]))
            .toMatchObject({ invalid: false, held: 0, filled: true, spent: 15003 });
    });

    it('a partial split fill keeps only the unfilled principal held', () => {
        expect(linked([fill('a', 1.5, 50.01, 7502)]))
            .toMatchObject({ invalid: false, held: 7501, filled: false });
    });

    it('a real one-cent excess is still refused', () => {
        const over: Ticket = { ...ticket, legs: [{ ...ticket.legs[0], limit: 7600 }] };
        const fills = [fill('a', 1, 75.02, 7502), fill('b', 1, 75.02, 7502)];
        const balance = legBalance(over, { ...over.legs[0], fills: ['a', 'b'] }, fills);
        expect(balance).toMatchObject({ invalid: true, held: 15003, filled: false });
    });
});
