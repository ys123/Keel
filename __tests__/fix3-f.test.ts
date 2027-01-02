import { describe, expect, it } from 'vitest';
import { contradictoryFill } from '@/lib/ledger/derive';
import { parseFlexXml } from '@/lib/ibkr/parse';
import { orderBudget } from '@/lib/order-budget';

// PR #177 fix round 2, batch F (funds false-positives / handoff): B-1 tax and
// transfer false positives, N5 paidToday window. DB-side N4/N6 in fix3-f-db.

describe('B-1 IBKR taxed fill: stored tax explains the net', () => {
    // qty x price = $100, netCash -$102, taxes -$2: a $2 gap, beyond the
    // max($1, 1%) band, so without the stored tax it reads as a contradiction.
    const fill = { qty: 2, price: 50, feesCents: 0, amountCents: -10200 };
    it('without the tax stored it still contradicts (legacy row)', () => {
        expect(contradictoryFill(fill, 'ibkr_flex')).toBe(true);
    });
    it('with taxesCents stored it does not', () => {
        expect(contradictoryFill({ ...fill, taxesCents: 200 }, 'ibkr_flex')).toBe(false);
    });
    it('a stored tax does not mask a real contradiction', () => {
        expect(contradictoryFill({ qty: 19, price: 50, feesCents: 0, amountCents: -9500, taxesCents: 200 }, 'ibkr_flex')).toBe(true);
    });
    it('the Flex parser stores the USD tax on the fill', () => {
        const xml = '<FlexQueryResponse><FlexStatements><FlexStatement accountId="SIM" toDate="20261222"><Trades>' +
            '<Trade tradeID="T" symbol="AAA" tradeDate="20261218" buySell="BUY" assetCategory="STK" currency="USD" quantity="2" tradePrice="50" netCash="-102" ibCommission="0" taxes="-2"/>' +
            '</Trades><CashTransactions/><Transfers/><CorporateActions/></FlexStatement></FlexStatements></FlexQueryResponse>';
        const r = parseFlexXml(xml);
        if (!r.ok) throw new Error('parse failed');
        expect(r.rows[0]).toMatchObject({ kind: 'fill', amountCents: -10200, taxesCents: 200 });
    });
});

describe('B-1 ACATS transfer fill is not a trade contradiction', () => {
    const fill = { qty: 2, price: 31, feesCents: 0, amountCents: 0 };
    it('transfer action / sourceRef are excluded from the scan', () => {
        expect(contradictoryFill({ ...fill, action: 'TRANSFER ACATS' }, 'ibkr_flex')).toBe(false);
        expect(contradictoryFill({ ...fill, sourceRef: 'ibkr:transfer:T8' }, 'ibkr_flex')).toBe(false);
    });
    it('the same numbers as a buy still contradict', () => {
        expect(contradictoryFill({ ...fill, action: 'BUY' }, 'ibkr_flex')).toBe(true);
    });
});

describe('N5 a later same-week fill does not release today\'s pending/held', () => {
    const dates = ['2027-01-19', '2027-01-25', '2027-02-01', '2027-02-08'];
    const budget = (buys: { date: string; symbol: string; spent: number; linkedDate?: string }[]) => orderBudget({
        cycle: { key: '2027-01', year: 2027, month: 1, dates, next: dates[0] },
        monthly: () => 100000, override: () => null, cap: 5025,
        closed: new Set<string>(), funding: [], choices: {}, ladder: false,
        ledger: {
            cashCents: 200000, importState: { state: 'ok', days: 0 }, reservations: {},
            activity: { asOf: '2027-01-20', from: '2027-01-01', buys,
                placed: [{ date: dates[0], symbol: 'QQQI', carry: 0, ladder: false }] },
        },
    });
    it('an unlinked Wednesday buy leaves the Tuesday mark pending and held', () => {
        const b = budget([{ date: '2027-01-20', symbol: 'QQQI', spent: 15000 }]);
        expect(b.pending).toBe(true);
        expect(b.held).toBeGreaterThan(0);
        expect(b.done).toBe(true); // the week is still spent (C-04)
    });
    it('the same fill linked to the mark releases pending/held', () => {
        const b = budget([{ date: '2027-01-20', symbol: 'QQQI', spent: 15000, linkedDate: dates[0] }]);
        expect(b.pending).toBe(false);
        expect(b.held).toBe(0);
    });
    it('a same-day fill still releases pending/held', () => {
        const b = budget([{ date: dates[0], symbol: 'QQQI', spent: 15000 }]);
        expect(b.pending).toBe(false);
        expect(b.held).toBe(0);
    });
});
