import { expect, it } from 'vitest';
import { parseFlexXml } from '@/lib/ibkr/parse';
import { isTradingDay } from '@/lib/nyse-calendar';
import { settleWeek } from '@/lib/shadow/simulate';

const wrap = (body: string) => '<FlexQueryResponse><FlexStatements count="1"><FlexStatement accountId="SIM" toDate="20261215">' +
    body + '</FlexStatement></FlexStatements></FlexQueryResponse>';
const valid = wrap('<Trades/><CashTransactions/>');

it('R01 accepts a complete envelope only, with the declared statement count', () => {
    expect(parseFlexXml(valid).ok).toBe(true);
    for (let i = 0; i < valid.length; i++) expect(parseFlexXml(valid.slice(0, i)).ok).toBe(false);
    for (const bad of [valid + valid, valid.replace('count="1"', 'count="2"'), wrap(''), wrap('<Trades></CashTransactions>'),
        wrap('<Trades/><Trade a="1" a="2"/>'), wrap('<Trades/><!DOCTYPE ignored>')]) expect(parseFlexXml(bad).ok).toBe(false);
    expect(parseFlexXml(wrap('<Trades/><!--<Trade quantity="99"/>-->'))).toMatchObject({ ok: true, rows: [] });
});

it('R06 rejects inconsistent signs for either USD leg and checks the currency', () => {
    const fx = '<Trade tradeID="X" assetCategory="CASH" symbol="EUR.USD" currency="USD" tradeDate="20261215" quantity="-100" buySell="SELL" proceeds="110"/>';
    expect(parseFlexXml(wrap(fx))).toMatchObject({ ok: true, rows: [{ amountCents: 11000 }] });
    for (const bad of [fx.replace('110', '-110'), fx.replace('SELL', 'BUY'), fx.replace('currency="USD"', 'currency="EUR"')]) {
        expect(parseFlexXml(wrap(bad))).toMatchObject({ ok: false, reason: 'invalid-trade' });
    }
});

it('R10 special closures do not hide ordinary missing sessions in a shadow week', () => {
    for (const day of ['2001-09-11', '2001-09-14', '2004-06-11', '2007-01-02', '2012-10-29', '2012-10-30']) expect(isTradingDay(day)).toBe(false);
    const bars = ['2012-10-22', '2012-10-23', '2012-10-24', '2012-10-25', '2012-10-26',
        '2012-10-31', '2012-11-01', '2012-11-02', '2012-11-05', '2012-11-06', '2012-11-07']
        .map(date => ({ date, open: 20, high: 21, low: 19, close: 20, splitFactor: 1 }));
    expect(settleWeek(bars, '2012-10-31')).not.toBeNull();
    expect(settleWeek(bars.filter(b => b.date !== '2012-11-01'), '2012-10-31')).toBeNull();
});

it('R06 requires USD proceeds for quote USD, accepts an unambiguous signed base USD leg', () => {
    const usd = '<Trade tradeID="X" assetCategory="CASH" symbol="USD.HKD" currency="HKD" tradeDate="20261215" quantity="-100" buySell="SELL" tradePrice="7.8"/>';
    expect(parseFlexXml(wrap(usd))).toMatchObject({ ok: true, rows: [{ amountCents: -10000 }] });
    for (const row of [usd.replace('SELL', 'BUY'), usd.replace('USD.HKD', 'EUR.USD').replace('"HKD"', '"USD"'),
        usd.replace('tradeID=', 'proceeds="bad" tradeID=')]) expect(parseFlexXml(wrap(row)).ok).toBe(false);
});
