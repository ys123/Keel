import { expect, it } from 'vitest';
import { parseFlexXml } from '@/lib/ibkr/parse';
import { removedBasis } from '@/lib/ledger/money';
import { valueLedger } from '@/lib/ledger/value';
import { freshOrderQuote, STREAM_SILENCE_MS } from '@/lib/order-live';
import { settleWeek } from '@/lib/shadow/simulate';

const flex = (body: string) => parseFlexXml(`<FlexQueryResponse><FlexStatement accountId="TEST" toDate="20261222">
    <Transfers/><CorporateActions>${body}</CorporateActions></FlexStatement></FlexQueryResponse>`);

it('untrusted trade direction cannot create a synthetic purchase', () => {
    for (const side of ['', 'UNKNOWN', 'BUY']) {
        const r = flex(`<Trade tradeID="t" symbol="AAA" tradeDate="20261221" quantity="-1" tradePrice="50"
            ibCommission="0" buySell="${side}" currency="USD"/>`);
        expect(r).toMatchObject({ ok: false, reason: 'invalid-trade' });
    }
    expect(flex('<Trade tradeID="s" symbol="AAA" tradeDate="20261221" quantity="1" tradePrice="50" ibCommission="0" buySell="SELL"/>'))
        .toMatchObject({ ok: true, rows: [{ qty: -1, amountCents: 5000 }] });
});

it('separates summary rows, paired cash actions, unresolved credits and missing debits', () => {
    const action = '<CorporateAction currency="USD" symbol="AAA" transactionID="X" reportDate="20261218" quantity="0" proceeds="7.31"/>';
    const cash = '<CashTransaction transactionID="X" type="Dividends" symbol="AAA" dateTime="20261218" currency="USD" amount="7.31"/>';
    expect(flex('<CashTransaction levelOfDetail="SUMMARY" type="Dividends" amount="42"/>')).toMatchObject({ ok: true, rows: [] });
    expect(flex(action + cash)).toMatchObject({ ok: true, rows: [{ amountCents: 731 }], warnings: [] });
    expect(flex(action)).toMatchObject({ ok: true, rows: [], warnings: [expect.stringContaining('7.31')] });
    expect(flex(action + cash.replace('7.31', '2.25'))).toMatchObject({ ok: false, reason: 'invalid-cash' });
    expect(flex(action.replace('proceeds="7.31"', 'proceeds="0" amount="-5"'))).toMatchObject({ ok: false, reason: 'invalid-cash' });
    expect(flex(action.replace('7.31', '-7.31'))).toMatchObject({ ok: false, reason: 'invalid-cash' });
});

it('allocates integer basis with exact half-cent ties and leaves the remainder to the last sale', () => {
    expect(removedBasis(4091, 0.51, 1.02)).toBe(2046);
    for (let h = 1; h <= 100; h++) {
        const units = h / 100;
        const cost = h * 31 + 1;
        const first = removedBasis(cost, units, units * 2);
        expect(first).toBe(Math.ceil(cost / 2));
        expect(removedBasis(cost - first, units, units) + first).toBe(cost);
    }
});

it('applies a reverse split before a sale in new units on that day regardless of import order', () => {
    const fill = (day: string, action: string, qty: number, amountCents: number) =>
        ({ kind: 'fill' as const, effectiveDate: day, postedDate: day, symbol: 'AAA', action, qty, amountCents });
    const rows = [fill('2026-01-05', 'BUY', 100, -100000), fill('2026-01-06', 'CA RS', -90, 0), fill('2026-01-06', 'SELL', -5, 55000)];
    for (const entries of [rows, [...rows].reverse()]) {
        expect(valueLedger(entries, { AAA: 110 }).positions[0]).toMatchObject({
            qty: 5, costCents: 50000, realizedCents: 5000, unrealizedCents: 5000, totalReturnCents: 10000,
        });
    }
});

it('uses exchange time for both quote sources, including the open and a short session', () => {
    const check = (stamp: string, received: string) => freshOrderQuote(30, Date.parse(stamp) / 1000, STREAM_SILENCE_MS, Date.parse(received));
    const now = '2026-12-22T14:31:00Z';
    expect(check('2026-12-22T14:30:00Z', now)).toBe(true);
    expect(check('2026-12-22T14:29:59Z', now)).toBe(false);
    expect(check('2026-12-21T20:59:59Z', now)).toBe(false);
    expect(check('2026-12-22T14:31:01Z', now)).toBe(false);
    expect(check('2026-12-22T14:30:00Z', '2026-12-22T14:32:01Z')).toBe(false);
    expect(check('2026-12-24T17:59:59Z', '2026-12-24T18:00:01Z')).toBe(false);
    expect(freshOrderQuote(50, undefined, STREAM_SILENCE_MS)).toBe(false);
});

it('respects the announced 2018 closure without allowing a missing ordinary session', () => {
    const days = ['2018-11-30', '2018-12-03', '2018-12-04', '2018-12-06', '2018-12-07', '2018-12-10'];
    const bars = days.map(date => ({ date, open: 100, high: 101, low: 99.98, close: 100, splitFactor: 1 }));
    expect(settleWeek(bars, days[1])).toEqual({ ruleFill: 10000, shadowFill: 10000 });
    expect(settleWeek(bars.filter(b => b.date !== '2018-12-06'), days[1])).toBeNull();
});

it('flags an unidentified share change on a sale date for a cost basis review', () => {
    const sale = '<Trade tradeID="s" symbol="AAA" tradeDate="20261221" quantity="-1" tradePrice="50" ibCommission="0" buySell="SELL"/>';
    const action = '<CorporateAction type="UNKNOWN" symbol="AAA" transactionID="a" reportDate="20261221" quantity="-3" proceeds="0"/>';
    expect(flex(action + sale)).toMatchObject({ ok: true, warnings: [expect.stringContaining('cost basis')] });
    expect(flex(action.replace('UNKNOWN', 'RS') + sale)).toMatchObject({ ok: true, warnings: [] });
});
