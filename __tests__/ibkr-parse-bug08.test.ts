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

describe('12-17 test report: every record not booked says date, what, amount and why', () => {
    it('a non-USD dividend lists its date, amount and currency', () => {
        const r = parseFlexXml(wrap('<CashTransactions><CashTransaction type="Dividends" symbol="D05" currency="SGD" amount="12.02" transactionID="c1" dateTime="20261201" levelOfDetail="DETAIL"/></CashTransactions><Transfers/><CorporateActions/>'));
        expect(r.ok && r.warnings).toEqual(['2026-12-01 · Dividends D05 · 12.02 SGD · not booked: only USD is booked']);
    });
    it('a corporate action without an id is listed, not skipped silently', () => {
        const r = parseFlexXml(wrap('<CorporateActions><CorporateAction type="SD" symbol="IBKR" currency="USD" quantity="0.0778" reportDate="20261110" levelOfDetail="DETAIL"/></CorporateActions><Transfers/>'));
        expect(r.ok && r.rows).toEqual([]);
        expect(r.ok && r.warnings[0]).toMatch(/^2026-11-10 · Corporate action SD IBKR 0\.0778 · not booked: no transactionID or date$/);
    });
    it('a query without Transfers or Corporate Actions says so', () => {
        const r = parseFlexXml(wrap('<Trades/>'));
        expect(r.ok && r.warnings).toEqual([expect.stringMatching(/^Flex Query sections Transfers, CorporateActions · not booked: not in the query/)]);
        const full = parseFlexXml(wrap('<Trades/><Transfers/><CorporateActions/>'));
        expect(full.ok && full.warnings).toEqual([]);
    });
});

describe('12-17 test report: the commission on a currency conversion is booked', () => {
    it('USD.HKD with a USD 2 commission → the deposit and a −$2.00 fee row', () => {
        const r = parseFlexXml(wrap('<Trades><Trade assetCategory="CASH" symbol="USD.HKD" currency="HKD" quantity="1280" tradePrice="7.81" proceeds="-9996.8" ibCommission="-2" ibCommissionCurrency="USD" tradeID="11" tradeDate="20261105" levelOfDetail="EXECUTION"/></Trades><Transfers/><CorporateActions/>'));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.rows.map((x) => [x.sourceRef, x.kind === 'cash_flow' ? x.type : x.kind, x.amountCents])).toEqual([
            ['ibkr:trade:11', 'deposit', 128000],
            ['ibkr:trade:11:fee', 'other', -200],
        ]);
    });
    it('a commission in another currency is listed, not booked', () => {
        const r = parseFlexXml(wrap('<Trades><Trade assetCategory="CASH" symbol="USD.HKD" currency="HKD" quantity="100" proceeds="-781" ibCommission="-15" ibCommissionCurrency="HKD" tradeID="12" tradeDate="20261105" levelOfDetail="EXECUTION"/></Trades><Transfers/><CorporateActions/>'));
        expect(r.ok && r.rows).toHaveLength(1);
        expect(r.ok && r.warnings).toEqual(['2026-11-05 · FX commission on USD.HKD · -15 HKD · not booked: only USD is booked']);
    });
});
