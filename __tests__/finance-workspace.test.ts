import { describe, expect, it } from 'vitest';
import { annualReview, type AnnualEntry, type CloseLookup } from '@/lib/review/annual';
import { returnPeriods, scopeQuality, pendingWeeks, unresolvedCost } from '@/lib/review/overview';
import type { FillQualityView } from '@/lib/review/store';
import { ledgerFilters, recordKind, recordMatches, type ListedEntry } from '@/lib/ledger/record-filters';
import { legBalance, snapshot, ticketHold, validateTicket, type Execution, type Ticket } from '@/lib/order-ticket';
import { orderFor } from '@/lib/order-calc';

const rows: AnnualEntry[] = [
    { account: 'a', date: '2025-12-01', kind: 'cash_flow', type: 'deposit', amountCents: 20000 },
    { account: 'a', date: '2025-12-02', kind: 'fill', symbol: 'ABC', qty: 2, amountCents: -10050, feesCents: 50 },
    { account: 'a', date: '2026-01-02', kind: 'cash_flow', type: 'distribution', amountCents: 110 },
    { account: 'a', date: '2026-01-02', kind: 'cash_flow', action: 'NRA Tax Adj', type: 'other', amountCents: -10 },
    { account: 'a', date: '2026-01-02', kind: 'fill', symbol: 'ABC', qty: .02, amountCents: -100, reinvestment: true },
    { account: 'a', date: '2026-01-05', kind: 'fill', symbol: 'XYZ', qty: 2, amountCents: 0, price: 50, action: 'TRANSFER IN' },
];
function calculate(entries: AnnualEntry[], close: CloseLookup) {
    const closed = new Set<string>();
    return returnPeriods(entries, annualReview({ entries, today: '2026-03-12', close, closed }), close, closed);
}

describe('returns use the ledger and annual valuation boundaries', () => {
    it('uses only external capital for funding and separates fees and net dividends exactly once', () => {
        const periods = calculate(rows, (symbol, date) => symbol === 'XYZ' ? 50 : date.startsWith('2025') ? 55 : 60);
        expect(periods.map(p => p.key)).toEqual(['2026', '2025', 'all']);
        expect(periods[0]).toMatchObject({ start: 20950, funding: 10000, income: 100, reinvested: 100, profit: 1120 });
        expect(periods[1]).toMatchObject({ start: 0, end: 20950, profit: 950, fees: 50 });
        expect(periods[2].profit).toBe(2070);
        for (const p of periods) expect(p.sources.reduce((s, r) => s + r.cents, 0)).toBe(p.profit);
    });
    it('does not invent prices, transfer basis or returns', () => {
        expect(calculate([], () => 1)).toEqual([]);
        expect(calculate(rows, () => null)[0]).toMatchObject({ profit: null, sources: [] });
        expect(calculate(rows.map(e => ({ ...e, price: undefined })), () => 50)[0]).toMatchObject({ profit: null, funding: null, xirr: null });
    });
    it('treats an unverified missing week independently of a known estimated cost', () => {
        const missing = { symbol: 'ABC', date: '2026-01-05', status: 'done' as const, limit: 600, plannedShares: 2, next: { date: '2026-01-12', price: 7 }, costCents: 200, settledShares: 2, remainingShares: 0, basis: 'recomputed' as const, reason: null };
        const view = { rows: [], missed: [missing], checked: [], planAccount: 'a', plannedDates: [missing.date], cycleOf: { [missing.date]: '2026-01' } } as unknown as FillQualityView;
        const scoped = scopeQuality(view, 'a')!;
        expect(pendingWeeks(scoped)).toHaveLength(1);
        expect(unresolvedCost(scoped)).toBe(true);
        expect(unresolvedCost({ ...scoped, checked: [missing.date] })).toBe(false);
        expect(unresolvedCost({ ...scoped, missed: [{ ...missing, costCents: null }], checked: [missing.date] })).toBe(true);
        expect(scopeQuality(view, 'b')!.total.planned).toBe(0);
    });
});

describe('scoped record filters', () => {
    const entry: ListedEntry = { portfolioName: 'Demo', account: 'a', symbol: 'ABC', action: 'Buy', id: 'entry1',
        source: 'manual', sourceRef: 'a', postedDate: '2026-01-12', effectiveDate: '2026-01-10', kind: 'fill',
        qty: .1, price: 10, amountCents: -110, feesCents: 10, description: 'demo', reinvestment: true };
    it('combines scope, date, source and query without allowing external redirect parameters', () => {
        const filters = ledgerFilters(new URLSearchParams('symbol=abc&from=2026-01-09&to=2026-01-11&source=manual&kind=fees&next=https://other.invalid'));
        expect(filters).not.toHaveProperty('next');
        expect(recordMatches(entry, 'a', filters)).toBe(true);
        expect(recordMatches(entry, 'b', filters)).toBe(false);
        expect(recordMatches(entry, null, { ...filters, kind: 'buy' })).toBe(false);
        expect(recordMatches(entry, 'a', { ...filters, source: 'ibkr_flex' })).toBe(false);
        expect(recordKind(entry)).toBe('reinvestment');
        expect(recordKind({ ...entry, amountCents: 0, action: 'TRANSFER IN' })).toBe('transfer');
    });
});

describe('saved order terms and partial receipts', () => {
    const ticket: Ticket = { symbol: 'ABC', date: '2026-12-14', legs: [
        { duration: 'Day', hundredths: 200, limit: 5000, reserved: 10000, state: 'open', fills: ['a'] },
        { duration: 'GTC', hundredths: 100, limit: 4900, reserved: 4900, state: 'open', fills: [] },
    ] };
    const fill: Execution = { id: 'a', symbol: 'ABC', date: ticket.date, price: 49, qty: 1, spent: 4900 };
    it('keeps unmatched quantity at the original limit and leaves the other leg unchanged', () => {
        expect(ticketHold(ticket, [fill])).toBe(9900);
        expect(legBalance(ticket, { ...ticket.legs[0], state: 'cancelled' }, [fill])).toMatchObject({ held: 0, spent: 4900 });
        expect(ticketHold(ticket, [])).toBe(14900);
        for (const changed of [{ symbol: 'DEF' }, { price: 51 }, { date: '2026-12-15' }, { qty: 3 }])
            expect(legBalance(ticket, ticket.legs[0], [{ ...fill, ...changed }]).invalid).toBe(true);
    });
    it('caps dollar orders by cumulative trade value and keeps fees out of the filled principal', () => {
        const leg = { ...ticket.legs[0], hundredths: null };
        const first = { ...fill, price: 10, qty: 6, spent: 6010 };
        const second = { ...first, id: 'b', qty: 4, spent: 4010 };
        const both = { ...leg, fills: ['a', 'b'] };
        expect(legBalance(ticket, leg, [{ ...first, qty: 50, spent: 50000 }])).toMatchObject({ invalid: true, held: 10000, filled: false });
        expect(legBalance(ticket, leg, [first])).toMatchObject({ invalid: false, spent: 6010, held: 4000, filled: false });
        expect(legBalance(ticket, both, [first, second])).toMatchObject({ invalid: false, spent: 10020, held: 0, filled: true });
        const over = [first, { ...second, qty: 4.001, spent: 4011 }];
        for (const state of ['open', 'cancelled', 'expired'] as const) {
            expect(legBalance(ticket, { ...both, state }, over)).toMatchObject({ invalid: true, held: 10000, filled: false });
        }
    });
    it('checks integer reservations for every mode and strips caller-supplied release flags', () => {
        for (const mode of ['whole', 'frac', 'amt'] as const) {
            const order = orderFor(42222, 5034, mode, .005);
            if (!order.ok) throw new Error('missing test order');
            expect(validateTicket(snapshot([order]), false)?.[0].reserved).toBe(order.reserved);
        }
        expect(validateTicket([{ ...ticket.legs[0], reserved: 1 }], false)).toBeNull();
        expect(validateTicket(ticket.legs, false)).toBeNull();
        expect(validateTicket(ticket.legs, true)?.[0]).toMatchObject({ state: 'open', fills: [] });
    });
});
