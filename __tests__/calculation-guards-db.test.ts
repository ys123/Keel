import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { ensurePortfolios } from '@/lib/portfolio';
import { importSchwabCsv, addManualFill, getLedger, saveStatement } from '@/lib/actions/ledger.actions';
import { createPortfolio, updatePortfolio } from '@/lib/actions/portfolio.actions';
import { getOrderGuide } from '@/lib/actions/order-settings.actions';
import { runIbkrSync } from '@/lib/ibkr/sync';
import { readAnnualEntries } from '@/lib/review/store';
import { valueLedger } from '@/lib/ledger/value';
import { cardGate } from '@/lib/order-guard';
import { orderBudget } from '@/lib/order-budget';
import { orderFor } from '@/lib/order-calc';
import { orderCycle } from '@/lib/boundary';
import { valueHistory } from '@/lib/ledger/dashboard';
import { valueAt } from '@/lib/review/annual';
import { accountCash } from '@/lib/ledger/account-cash';
import { parseFlexXml } from '@/lib/ibkr/parse';
import { markOrderPlaced } from '@/lib/actions/order-settings.actions';
import { deriveHoldings } from '@/lib/ledger/derive';
import { setBoundaryChoice } from '@/lib/actions/boundary.actions';
import { buyDates } from '@/lib/nyse-calendar';
import { addDays, shiftMonth } from '@/lib/nyse-calendar';
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/cache', () => ({ revalidatePath: () => { } }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'audit', requireUserIdForRead: async () => 'audit' }));
vi.mock('@/lib/ledger/prices', () => ({ getLedgerPrices: async (symbols: string[]) => ({ prices: Object.fromEntries(symbols.map(s => [s, 100])) }) }));
vi.mock('@/lib/rate-limit', () => ({ isRateLimited: async () => false }));
vi.mock('@/lib/market/base-rates', () => ({ getBaseRates: async () => null }));
const user = 'audit';
const header = 'Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount';
const upload = (attr: string) => ({ fileName: 'synthetic.xml', xml: '<FlexQueryResponse><FlexStatements><FlexStatement accountId="SIM" toDate="20250103"><Trades><Trade tradeID="T" symbol="AAA" tradeDate="20250103" buySell="BUY" assetCategory="STK" currency="USD" quantity="2" tradePrice="50" ibCommission="-1" ' + attr + ' /></Trades><Transfers/><CorporateActions/></FlexStatement></FlexStatements></FlexQueryResponse>' });
beforeAll(startMemoryDb, 120000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T20:00:00Z'));
    await clearMemoryDb();
    await ensurePortfolios(user);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const time = (day: string) => vi.setSystemTime(new Date(day + 'T19:00:00Z'));
async function prefs(rolloverMode: string, reinvestmentMode: string, reserve = 0) {
    expect(await updatePortfolio('schwab', { name: 'ETF', source: 'schwab_csv', role: 'etf', rolloverMode, reinvestmentMode, cashReserveCents: reserve })).toEqual({ ok: true });
}
const closed = new Set<string>();
async function inspect(day: string, M: number, price = 1000, verified = false) {
    time(day);
    const g = await getOrderGuide('QQQI');
    const c = orderCycle(day, closed, [], {})!;
    const b = orderBudget({ cycle: c, closed, funding: [], choices: {}, ledger: g, monthly: () => M, cap: price, override: () => null, ladder: false, verified });
    return { today: day, next: c.next, failed: g.failed, cash: g.cashCents, import: g.importState.state, opening: g.opening, roll: b.rollover, spent: b.spent, credit: b.dividendCredit, drip: b.dividendReserve, prior: b.priorDrip, remaining: b.remaining, held: b.held, available: b.available, amount: b.amount, done: b.done, pending: b.pending };
}

it('reconciliation cash across posting dates and a pending sale', async () => {
    const c = [header, '12/01/2026,MoneyLink Transfer,,Fund,,,,100', '12/03/2026,Buy,QQQI,Stock,1,30,,-30', '12/23/2026 as of 12/22/2026,Sell,QQQI,Stock,1,40,,40'].join('\n');
    expect(await importSchwabCsv('t.csv', c, 'schwab')).toMatchObject({ ok: true, added: 3 });
    await saveStatement({ cash: '70', positions: [], cashOnly: true, asOf: '2026-12-22', account: 'schwab' });
    const a = await getLedger('schwab');
    time('2026-12-23');
    const b = await getLedger('schwab');
    expect(a.reconcile?.ok).toBe(true);
    expect(b.reconcile).toEqual(a.reconcile);
    expect([a.holdings.cashCents, b.holdings.cashCents]).toEqual([7000, 11000]);
});

it('unposted positive flow vs cash statement, guide and yearly performance', async () => {
    await importSchwabCsv('t.csv', [header, '12/23/2026 as of 12/21/2026,MoneyLink Transfer,,Transfer,,,,100'].join('\n'), 'schwab');
    await saveStatement({ cash: '0', positions: [], cashOnly: true, asOf: '2026-12-22', account: 'schwab' });
    const v = await getLedger('schwab');
    const annual = await readAnnualEntries(user);
    const g = await getOrderGuide('QQQI');
    time('2026-12-24');
    const v2 = await getLedger('schwab');
    const h = valueHistory(v2.entries, {}, ['2026-12-21', '2026-12-22', '2026-12-23']);
    const yearly = valueAt(await readAnnualEntries(user), '2026-12-22', () => 0);
    expect(v.reconcile?.ok).toBe(true);
    expect([g.cashCents, annual.length, yearly]).toEqual([0, 0, 0]);
    expect(h.map(point => point.valueCents)).toEqual([0, yearly, 10000]);
});

it('statement difference must be distinguishable from an exact zero', async () => {
    await importSchwabCsv('t.csv', [header, '12/21/2026,MoneyLink Transfer,,Transfer,,,,100'].join('\n'), 'schwab');
    await saveStatement({ asOf: '2026-12-22', cash: '99.99', positions: [], cashOnly: true, account: 'schwab' });
    const v = await getLedger('schwab');
    expect(v.reconcile?.cash.diff).toBe(1);
    expect(await getOrderGuide('QQQI')).toMatchObject({ failed: true, reconciliationConflict: true });
});

it('incomplete opening trade cannot create a fictitious asset on ledger chart', async () => {
    await importSchwabCsv('t.csv', [header, '12/21/2026,Sell,AAA,Fund,1,40,,40'].join('\n'), 'schwab');
    const v = await getLedger('schwab');
    const h = valueHistory(v.entries, { AAA: [{ date: '2026-12-21', close: 40 }] }, ['2026-12-21']);
    const value = valueLedger(v.entries, { AAA: 40 });
    const yearly = valueAt(await readAnnualEntries(user), '2026-12-22', () => 40);
    const g = await getOrderGuide('AAA');
    expect(g.failed).toBe(true);
    expect([h[0].valueCents, yearly, value.totals.accountValueCents]).toEqual([0, 0, 0]);
});

it('statement differs in cash only, proposed budget exceeds statement', async () => {
    await importSchwabCsv('t.csv', [header, '12/09/2026,MoneyLink Transfer,,Transfer,,,,500', '12/09/2026,Buy,QQQI,F,1,100,,-100', '12/14/2026,Buy,QQQI,F,1,100,,-100', '12/21/2026,Buy,QQQI,F,1,100,,-100'].join('\n'), 'schwab');
    await saveStatement({ cash: '10', positions: [{ symbol: 'QQQI', qty: '3' }], asOf: '2026-12-22', account: 'schwab' });
    const v = await getLedger('schwab'), b = await inspect('2026-12-22', 50000);
    expect(v.reconcile?.ok).toBe(false);
    expect(b.failed).toBe(true);
    expect(b.amount).toBe(0);
    time('2026-12-23');
    await saveStatement({ cash: '200', positions: [{ symbol: 'QQQI', qty: '3' }], asOf: '2026-12-23', account: 'schwab' });
    expect((await inspect('2026-12-23', 50000)).amount).toBe(10000);
});

it('concurrent manual sells for the same last share', async () => {
    const counts = [];
    for (let i = 0; i < 6; i++) {
        const a = { date: '2026-12-21', symbol: 'AAA' + i, account: 'schwab', qty: 1, price: 30, fees: '0' };
        expect((await addManualFill(a)).ok).toBe(true);
        const s = { ...a, qty: -1, note: 'sold', date: '2026-12-22' };
        const results = await Promise.all([addManualFill(s), addManualFill(s)]);
        counts.push(results.filter(r => r.ok).length);
    }
    const v = await getLedger('schwab'), g = await getOrderGuide('QQQI');
    expect(v.missingBasis ?? []).toEqual([]);
    expect(g.failed).toBeFalsy();
    expect(counts.every(c => c === 1)).toBe(true);
}, 30000);

it('same Flex ID, two different amounts inside one report', async () => {
    const a = upload('netCash="-101"'), b = upload('netCash="-111"');
    a.xml = a.xml.replace('</Trades>', b.xml.match(/<Trade .*?\/>/)![0] + '</Trades>');
    const r = await runIbkrSync(user, a);
    const v = await getLedger('ibkr');
    expect(r.ok).toBe(false);
    expect(v.entries).toHaveLength(0);
    expect(v.lastImport).toBeNull();
});

it('broker snapshot with no position section is not proof of zero shares', async () => {
    const xml = '<FlexQueryResponse><FlexStatements><FlexStatement accountId="SIM" toDate="20261221"><CashReport><CashReportCurrency currency="USD" endingCash="0"/></CashReport><Trades/><Transfers/><CorporateActions/></FlexStatement></FlexStatements></FlexQueryResponse>';
    const r = await runIbkrSync(user, { fileName: 'no-positions.xml', xml });
    const v = await getLedger('ibkr');
    expect(r.ok).toBe(true);
    expect(v.reconcile?.ok).not.toBe(true);
});

it('manual decimal half-up rounding for a one-share purchase', async () => {
    const r = await addManualFill({ date: '2026-12-21', symbol: 'ABC', qty: 1, price: 1.005, fees: '0', account: 'schwab' });
    const v = await getLedger('schwab');
    expect(r.ok).toBe(true);
    expect(v.holdings.cashCents).toBe(-101);
});

it('missing Flex price must not leave a debit out of an order-ready import', async () => {
    const a = upload('netCash="-101"');
    a.xml = a.xml.replace('tradePrice="50"', 'tradePrice=""');
    a.xml = a.xml.replace('<Transfers/>', '<Transfers><Transfer transactionID="T9" assetCategory="CASH" currency="USD" direction="IN" date="20261221" cashTransfer="130" /></Transfers>');
    const r = await runIbkrSync(user, a);
    const v = await getLedger('ibkr');
    expect(r.ok).toBe(false);
    expect(v.entries).toHaveLength(0);
    expect(v.lastImport).toBeNull();
});

it('old DRIP keeps its pending amount with rollover turned off', async () => {
    await prefs('off', 'drip');
    await importSchwabCsv('t.csv', [header, '12/07/2026,Non-Qualified Div,QQQI,F,,,,20', '12/09/2026,MoneyLink Transfer,,Transfer,,,,80'].join('\n'), 'schwab');
    const b = await inspect('2026-12-09', 10000);
    expect(b.available).toBe(8000);
});

it('previous-week buy cannot be counted simultaneously as done and unspent', async () => {
    const r = await importSchwabCsv('t.csv', [header, '12/09/2026,MoneyLink Transfer,,Transfer,,,,500', '12/09/2026,Buy,QQQI,Fund,1,100,,-100', '12/14/2026,Buy,QQQI,Fund,1,100,,-100', '12/21/2026,Buy,QQQI,Fund,1,100,,-100'].join('\n'), 'schwab');
    expect(r.ok).toBe(true);
    const b = await inspect('2026-12-22', 50000);
    expect(b.amount).toBe(10000);
});

it('two ETF accounts marking the same day after changing plan owner', async () => {
    // Recorded the day after (no-ticket marks are for earlier placements, B-8).
    time('2026-12-22');
    const date = '2026-12-21';
    const m1 = await markOrderPlaced(date, 'QQQI');
    const a = await updatePortfolio('schwab', { name: 'Prev', source: 'schwab_csv', role: 'record' });
    const c = await createPortfolio({ name: 'New', source: 'manual', role: 'etf' });
    const m2 = await markOrderPlaced(date, 'SCHD');
    const g = await getOrderGuide('SCHD');
    expect([m1.ok, a.ok, c.ok, m2.ok]).toEqual([true, true, true, true]);
    expect(g.placed).toBe(true);
});

it('transfer out with no cash proceeds is not a sale at zero', async () => {
    const a = upload('netCash="-101"');
    a.xml = a.xml.replace('<Transfers/>', '<Transfers><Transfer transactionID="T5" type="ACATS" symbol="AAA" direction="OUT" quantity="1" transferPrice="50" assetCategory="STK" currency="USD" date="20250106"/></Transfers>');
    const r = await runIbkrSync(user, a);
    const v = await getLedger('ibkr');
    const t = valueLedger(v.entries, { AAA: 50 });
    expect(r.ok).toBe(true);
    expect(v.holdings.positions.AAA).toBe(1);
    expect(t.totals.realizedCents).toBe(0);
    expect(t.totals.costCents).toBe(5050);
    expect(t.depositsCents).toBe(-5000);
});

it('opposite FX pair directions, USD as quote currency', () => {
    const mk = (side: string, q: number, proceeds: number) => '<Trade tradeID="' + side + '" symbol="EUR.USD" tradeDate="20261218" buySell="' + side + '" assetCategory="CASH" currency="USD" quantity="' + q + '" tradePrice="1.1" proceeds="' + proceeds + '" ibCommission="-2" ibCommissionCurrency="USD"/>';
    const xml = upload('').xml.replace(/<Trade .*?\/>/, mk("SELL", -100, 110) + mk("BUY", 20, -22));
    const data = parseFlexXml(xml);
    if (!data.ok)
        throw Error(data.reason);
    const balance = deriveHoldings(data.rows);
    expect(balance.cashCents).toBe(8400);
});

it('positive control with principal rollover, pending DRIP and cash reserve', async () => {
    await prefs('principal', 'drip', 500);
    await importSchwabCsv('t.csv', [header, '12/07/2026,Non-Qualified Div,QQQI,F,,,,20', '12/09/2026,MoneyLink Transfer,,Transfer,,,,80'].join('\n'), 'schwab');
    const b = await inspect('2026-12-09', 10000);
    expect(b.available).toBe(7500);
});

it('database reproduction of D1 merge using a new dividend', async () => {
    time('2027-02-05');
    await prefs('principal', 'drip');
    const merge = await setBoundaryChoice('2027-02-08', 'merge');
    expect(merge.ok).toBe(true);
    const ds = buyDates(2027, 1);
    expect(ds.at(-1)).toBe('2027-02-08');
    time('2027-02-09');
    const lines = [header, '01/08/2027,MoneyLink Transfer,,Fund,,,,' + (ds.length * 100 - 20), ...ds.slice(0, -1).map(d => d.slice(5, 7) + '/' + d.slice(-2) + '/2027,Buy,QQQI,Fund,2,50,,-100'), '02/09/2027,Non-Qualified Div,QQQI,F,,,,20'];
    const r = await importSchwabCsv('t.csv', lines.join('\n'), 'schwab');
    expect(r.ok).toBe(true);
    const g = await getOrderGuide('QQQI'), choices = { '2027-02-08': 'merge' as const };
    const cycle = orderCycle('2027-02-09', closed, [], choices)!;
    const b = orderBudget({ cycle, closed, funding: [], choices, ledger: g, monthly: k => k === '2027-01' ? ds.length * 10000 : 40000, cap: 5000, override: () => null, ladder: false, verified: false });
    const o = orderFor(b.amount, 4976, 'frac', .005);
    expect(g.next).toBe('2027-02-09');
    expect(g.cashCents).toBe(10000);
    expect(b.dividendReserve).toBe(2000);
    expect(b.amount).toBe(8000);
    expect(o.ok && o.reserved <= 8000).toBe(true);
});

it('18 funding cycles, 90 entries, year boundaries, dividend, tax, DRIP and a cash reserve', async () => {
    await prefs('principal', 'drip', 500);
    const us = (d: string) => d.slice(5, 7) + '/' + d.slice(-2) + '/' + d.slice(0, 4);
    for (let i = 0; i < 18; i++) {
        const [y, m] = shiftMonth(2026, 12, i), dates = buyDates(y, m), d = dates[0];
        time(d);
        const put = await importSchwabCsv('start.csv', [header, us(addDays(d, -1)) + ',MoneyLink Transfer,,Fund,,,,100'].join('\n'), 'schwab');
        expect(put).toMatchObject({ ok: true, added: 1 });
        const g = await inspect(d, 10000, 1000);
        time(dates[1]);
        const e = us(dates[1]);
        const batch = [header, us(d) + ',Buy,QQQI,F,2,45,,-90', e + ',Reinvest Dividend,QQQI,F,,,,5', e + ',NRA Tax Adj,QQQI,F,,,,-0.50', e + ',Reinvest Shares,QQQI,F,0.1,45,,-4.50'].join('\n');
        const run = await importSchwabCsv('end.csv', batch, 'schwab');
        expect(run).toMatchObject({ ok: true, added: 4 });
        const ledger = await getLedger('schwab'), a = await accountCash(mongoose, user, 'schwab', dates[1]);
        expect([a.cash, ledger.holdings.cashCents, ledger.holdings.positions.QQQI]).toEqual([1000 * (i + 1), 1000 * (i + 1), 21 * (i + 1) / 10]);
        expect([g.cash, g.roll, g.available, g.amount]).toEqual([10000 + 1000 * i, 1000 * i, 9500 + 1000 * i, Math.floor((9500 + 1000 * i) / dates.length)]);
    }
}, 120000);

it('identical buy and sale price with no fee should round symmetrically', async () => {
    const q = { account: 'schwab', date: '2026-12-21', symbol: 'XYZ', qty: 1, price: 1.125, fees: '0' };
    expect((await addManualFill(q)).ok).toBe(true);
    expect((await addManualFill({ ...q, date: '2026-12-22', qty: -1, note: 'sale' })).ok).toBe(true);
    const v = await getLedger('schwab');
    expect(v.holdings.cashCents).toBe(0);
});

it('an unrelated import cannot clear an incomplete execution, but the corrected trade can', async () => {
    const valid = upload('netCash="-101"');
    const bad = { ...valid, xml: valid.xml.replace('tradePrice="50"', 'tradePrice=""') };
    expect((await runIbkrSync(user, bad)).ok).toBe(false);
    expect((await getLedger('ibkr')).incompleteImport).toBe(true);
    const other = { ...valid, xml: valid.xml.replace('tradeID="T"', 'tradeID="OTHER"') };
    expect((await runIbkrSync(user, other)).ok).toBe(true);
    await expect(accountCash(mongoose, user, 'ibkr', '2026-12-22')).rejects.toThrow('Unverified');
    expect((await runIbkrSync(user, valid)).ok).toBe(true);
    expect((await accountCash(mongoose, user, 'ibkr', '2026-12-22')).cash).toBe(-20200);
    expect((await getLedger('ibkr')).incompleteImport).toBeFalsy();
});

it('a share transfer without cost keeps the position visible and blocks orders', async () => {
    const data = upload('netCash="-101"');
    data.xml = data.xml.replace('<Transfers/>', '<Transfers><Transfer transactionID="T8" type="ACATS" symbol="BBB" direction="IN" quantity="2" assetCategory="STK" currency="USD" date="20250106"/></Transfers>');
    expect((await runIbkrSync(user, data)).ok).toBe(true);
    const v = await getLedger('ibkr');
    expect(v.holdings.positions.BBB).toBe(2);
    expect(v.missingBasis).toContain('BBB');
    await expect(accountCash(mongoose, user, 'ibkr', '2026-12-22')).rejects.toThrow('Unverified');
});

it('a reconciled empty statement establishes a real zero balance before the first import', async () => {
    expect((await getOrderGuide('QQQI')).cashCents).toBeNull();
    expect(await saveStatement({ cash: '0', positions: [], cashOnly: true, asOf: '2026-12-22', account: 'schwab' })).toEqual({ ok: true });
    const guide = await getOrderGuide('QQQI');
    expect(guide.cashCents).toBe(0);
    expect(cardGate({ ...guide, reservedCents: 1 })?.kind).toBe('cash_short');
});

it('a corrected Flex transfer can complete its missing basis exactly once', async () => {
    const data = upload('netCash="-101"');
    data.xml = data.xml.replace('<Transfers/>', '<Transfers><Transfer transactionID="T8" type="ACATS" symbol="BBB" direction="IN" quantity="2" assetCategory="STK" currency="USD" date="20250106"/></Transfers>');
    expect((await runIbkrSync(user, data)).ok).toBe(true);
    const corrected = { ...data, xml: data.xml.replace('symbol="BBB"', 'symbol="BBB" transferPrice="31"') };
    for (let i = 0; i < 2; i++) expect(await runIbkrSync(user, corrected)).toMatchObject({ ok: true, added: 0 });
    const v = await getLedger('ibkr');
    expect(v.holdings.positions.BBB).toBe(2);
    expect(v.missingBasis ?? []).toEqual([]);
    expect(valueLedger(v.entries, { AAA: 50, BBB: 31 }).depositsCents).toBe(6200);
    expect((await accountCash(mongoose, user, 'ibkr', '2026-12-22')).cash).toBe(-10100);
    expect((await runIbkrSync(user, { ...data, xml: corrected.xml.replace('transferPrice="31"', 'transferPrice="42"') })).ok).toBe(false);
    expect(valueLedger((await getLedger('ibkr')).entries, {}).depositsCents).toBe(6200);
});
