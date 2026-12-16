// Test report BUG-08: the IBKR ledger kept $1,113 of cash IBKR no longer held. Dollars sold for another currency and
// transfers were never booked; now they are, and what can't be booked is a warning (shown on /ledger).
import { describe, expect, it } from 'vitest';
import { parseFlexXml } from '@/lib/ibkr/parse';

const wrap = (body: string) => `<FlexQueryResponse><FlexStatements><FlexStatement accountId="U1" toDate="20261208">${body}</FlexStatement></FlexStatements></FlexQueryResponse>`;

describe('IBKR Flex: money and shares leaving or arriving other ways', () => {
    it('USD sold for SGD is a negative deposit row', () => {
        const r = parseFlexXml(wrap('<Trades><Trade assetCategory="CASH" symbol="USD.SGD" currency="SGD" quantity="-1113.32" tradePrice="1.35" proceeds="1503" tradeID="9" tradeDate="20261020" levelOfDetail="EXECUTION"/></Trades>'));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.rows).toHaveLength(1);
        expect(r.rows[0]).toMatchObject({ kind: 'cash_flow', type: 'deposit', amountCents: -111332, action: 'FX OUT' });
    });
    it('SGD sold for USD is still a positive deposit row', () => {
        const r = parseFlexXml(wrap('<Trades><Trade assetCategory="CASH" symbol="USD.SGD" currency="SGD" quantity="500" tradePrice="1.35" proceeds="-675" tradeID="8" tradeDate="20261020" levelOfDetail="EXECUTION"/></Trades>'));
        expect(r.ok && r.rows[0]).toMatchObject({ amountCents: 50000, action: 'FX' });
    });
    it('a cash transfer out and a share transfer in are booked', () => {
        const r = parseFlexXml(wrap('<Transfers>'
            + '<Transfer type="INTERNAL" direction="OUT" assetCategory="CASH" symbol="--" currency="USD" cashTransfer="200" transactionID="t1" date="20261101"/>'
            + '<Transfer type="INTERNAL" direction="IN" assetCategory="STK" symbol="IBKR" currency="USD" quantity="0.0778" transferPrice="64.2" transactionID="t2" date="20261102"/>'
            + '</Transfers>'));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.rows.find((x) => x.sourceRef === 'ibkr:transfer:t1')).toMatchObject({ kind: 'cash_flow', amountCents: -20000 });
        expect(r.rows.find((x) => x.sourceRef === 'ibkr:transfer:t2')).toMatchObject({ kind: 'fill', symbol: 'IBKR', qty: 0.0778, amountCents: 0 });
    });
    it('a transfer it cannot book is a warning, not dropped', () => {
        const r = parseFlexXml(wrap('<Transfers><Transfer type="ACATS" direction="IN" assetCategory="CASH" currency="SGD" cashTransfer="100" transactionID="t3" date="20261101"/></Transfers>'));
        expect(r.ok && r.rows).toEqual([]);
        expect(r.ok && r.warnings.join()).toMatch(/not booked/);
    });
});
