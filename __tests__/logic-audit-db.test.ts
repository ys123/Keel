import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/cache', () => ({ revalidatePath: () => { } }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'audit', requireUserIdForRead: async () => 'audit' }));
vi.mock('@/lib/ledger/prices', () => ({ getLedgerPrices: async (symbols: string[]) => ({ prices: Object.fromEntries(symbols.map(s => [s, 100])) }) }));
vi.mock('@/lib/rate-limit', () => ({ isRateLimited: async () => false }));
vi.mock('@/lib/market/base-rates', () => ({ getBaseRates: async () => null }));
import { ensurePortfolios, getPortfolios } from '@/lib/portfolio';
import { importSchwabCsv, addManualFill, deleteManualEntry, addManualCashFlow, getLedger, saveStatement } from '@/lib/actions/ledger.actions';
import { archivePortfolio, createPortfolio, updatePortfolio } from '@/lib/actions/portfolio.actions';
import { resolveSource } from '@/lib/market/grid';
import { readHoldingStart } from '@/lib/chart/holding-start';
import { getOrderGuide, getOrderSettings, saveOrderSettings } from '@/lib/actions/order-settings.actions';
import { ibkrPortfolioId, runIbkrSync } from '@/lib/ibkr/sync';
import { readAnnualEntries, getAnnualReview, getCycleReview } from '@/lib/review/store';
import { valueLedger } from '@/lib/ledger/value';
import { cashFlowModel } from '@/database/models/ledger.model';
import { syncOffPlanFills } from '@/lib/behavior-review';
import { addDays, nowInNewYork } from '@/lib/nyse-calendar';
const user = 'audit';
const col = (name: string) => mongoose.connection.db!.collection(name);
const header = 'Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount';
const deposit = '01/02/2025,MoneyLink Transfer,,Transfer,,,,100';
const buy = '01/03/2025,Buy,AAA,Fund,1,30,,-30';
const csv = [header, deposit, buy].join('\n');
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
it('C1 normal imports are idempotent within a portfolio and isolated across portfolios', async () => {
    const p = await createPortfolio({ name: 'Second', role: 'record', source: 'schwab_csv' });
    if (!p.ok)
        throw Error('fixture');
    for (const id of ['schwab', p.id]) {
        expect(await importSchwabCsv('demo.csv', csv, id)).toMatchObject({ ok: true, added: 2 });
        expect(await importSchwabCsv('repeat.csv', csv, id)).toMatchObject({ ok: true, added: 0, skipped: 2 });
        expect(valueLedger((await getLedger(id)).entries, { AAA: 30 }).cashCents).toBe(7000);
    }
}, 30000);
it('C2 normal Flex trade includes the cash debit', async () => {
    expect(await runIbkrSync(user, upload('netCash="-101"'))).toMatchObject({ ok: true, added: 1 });
    expect((await getLedger('ibkr')).entries[0].amountCents).toBe(-10100);
});
it.each(['', 'netCash=""'])('D1 incomplete Flex %s must not book free shares', async (attr) => {
    const result = await runIbkrSync(user, upload(attr));
    const entries = (await getLedger('ibkr')).entries;
    if (entries.length)
        expect(entries[0].amountCents).toBe(-10100);
    else
        expect(!result.ok || result.warnings.length > 0).toBe(true);
});
it('D2 a bound connection must not post into an unrelated Flex portfolio after archive', async () => {
    const p = await createPortfolio({ name: 'Other', role: 'record', source: 'ibkr_flex' });
    if (!p.ok)
        throw Error('fixture');
    await col('ibkr_connections').insertOne({ userId: user, portfolioId: 'ibkr' });
    expect(await ibkrPortfolioId(user)).toBe('ibkr');
    const archived = await archivePortfolio('ibkr', true);
    if (!archived.ok)
        return;
    const id = await ibkrPortfolioId(user);
    const r = await runIbkrSync(user, upload('netCash="-101"'));
    expect(id).toBeNull();
    expect(r.ok).toBe(false);
    const entries = (await getLedger(p.id)).entries;
    expect(entries).toHaveLength(0);
});
it('D3 concurrent creates must preserve the unique active ETF role', async () => {
    for (let attempt = 1; attempt <= 6; attempt++) {
        if (attempt > 1) {
            await clearMemoryDb();
            await ensurePortfolios(user);
        }
        expect(await updatePortfolio('schwab', { name: 'ETF', role: 'record', source: 'schwab_csv' })).toEqual({ ok: true });
        const saved = await Promise.all(['A', 'B'].map(name => createPortfolio({ name, source: 'manual', role: 'etf' })));
        const list = (await getPortfolios(user)).filter(p => p.role === 'etf');
        expect(saved.filter(r => r.ok)).toHaveLength(1);
        expect(list).toHaveLength(1);
    }
}, 30000);
it.each([['empty', header], ['old repeat', csv]])('D4 stale ledger should remain unverified after %s upload', async (_, content) => {
    expect(await importSchwabCsv('demo.csv', csv, 'schwab')).toMatchObject({ ok: true, added: 2 });
    await col('ledger_imports').updateMany({ userId: user }, { $set: { createdAt: new Date(Date.now() - 60 * 86400000) } });
    expect((await getOrderGuide('AAA')).importState.state).toBe('stale');
    const result = await importSchwabCsv('repeat.csv', content, 'schwab');
    if (result.ok) expect(result.added).toBe(0);
    const g = await getOrderGuide('AAA');
    expect(g.importState.state).toBe('stale');
});
it.each(['bad-date', '02/30/2025'])('D5 transaction with %s must not be silently skipped or misdated', async (date) => {
    const r = await importSchwabCsv('invalid.csv', csv.replace('01/03/2025', date), 'schwab');
    const g = await getOrderGuide('AAA');
    expect(g.cashCents).toBeNull();
    expect(r.ok && !r.warnings.length).toBe(false);
});
it.each(['1,23', '--10.00', '(-10)'])('D6 ambiguous manual input %s cannot change the balance', async (amount) => {
    const r = await addManualCashFlow({ account: 'schwab', date: '2025-01-02', type: 'deposit', amount });
    expect(r.ok).toBe(false);
});
it.each(['2025-02-30', '2099-10-01'])('D7 statement date %s cannot become current', async (asOf) => {
    const r = await saveStatement({ account: 'schwab', asOf, cash: '5.00', positions: [], cashOnly: true });
    expect(r.ok).toBe(false);
});
it('D7 duplicate statement ticker cannot silently overwrite shares', async () => {
    const r = await saveStatement({ account: 'schwab', asOf: '2025-01-01', cash: '5.00', positions: [{ symbol: 'AAA', qty: '3' }, { symbol: 'aaa', qty: '2' }] });
    if (!r.ok)
        return;
    const positions = (await getLedger('schwab')).statement?.positions;
    expect(positions?.AAA).toBe(5);
});
it('D8 future posting must not inflate review cash compared with ledger', async () => {
    const r = await importSchwabCsv('future.csv', [header, deposit.replace('01/02/2025', '01/02/2099 as of 01/02/2025')].join('\n'), 'schwab');
    expect(r).toMatchObject({ ok: true, added: 1 });
    const live = (await getLedger('schwab')).entries;
    const annual = await readAnnualEntries(user);
    const actual = await getAnnualReview();
    expect(actual.years).toHaveLength(0);
    expect(live).toHaveLength(0);
    expect(annual).toHaveLength(0);
});
it('D9 archived accounts should be excluded from both performance views', async () => {
    expect(await importSchwabCsv('demo.csv', csv, 'schwab')).toMatchObject({ ok: true, added: 2 });
    expect(await archivePortfolio('schwab', true)).toEqual({ ok: true });
    const annual = await getAnnualReview();
    const cycle = await getCycleReview();
    expect(annual.years).toHaveLength(0);
    expect(cycle.rows.filter(r => r.account === 'schwab')).toHaveLength(0);
});
it('D1 a corrected Flex trade cannot remain silently zero after re-import', async () => {
    const a = await runIbkrSync(user, upload(''));
    if (!a.ok)
        return;
    const b = await runIbkrSync(user, upload('netCash="-101"'));
    const entries = (await getLedger('ibkr')).entries;
    if (b.ok)
        expect(entries.map(e => e.amountCents)).toEqual([-10100]);
});
it('D10 stale Flex history should not be automatically marked fresh for a cash-mode ETF', async () => {
    await updatePortfolio('schwab', { name: 'S', source: 'schwab_csv', role: 'record' });
    expect(await updatePortfolio('ibkr', { name: 'I', source: 'ibkr_flex', role: 'etf', reinvestmentMode: 'cash', rolloverMode: 'off' })).toEqual({ ok: true });
    expect(await runIbkrSync(user, upload('netCash="-101"'))).toMatchObject({ ok: true, added: 1 });
    expect(await col('ledger_imports').updateMany({ userId: user }, { $set: { createdAt: new Date(Date.now() - 60 * 86400000) } })).toMatchObject({ matchedCount: 1 });
    const g = await getOrderGuide('AAA');
    expect(g.importState.state).toBe('stale');
});
it('D11 a symbol change in a second tab should not silently roll back the monthly amount', async () => {
    await saveOrderSettings({ month: { '2026-12': '200' }, sym: 'AAA' });
    const tabA = await getOrderSettings(), tabB = await getOrderSettings();
    expect(tabB?.month['2026-12']).toBe('200');
    await saveOrderSettings({ ...tabA, month: { '2026-12': '500' } });
    expect((await getOrderSettings())?.month['2026-12']).toBe('500');
    const result = await saveOrderSettings({ ...tabB, sym: 'BBB' });
    const current = await getOrderSettings();
    expect(result.ok).toBe(false);
    expect(current?.month['2026-12']).toBe('500');
});
it('D12 a formatting change alone should not book the same CSV transactions twice without review', async () => {
    expect(await importSchwabCsv('a.csv', csv, 'schwab')).toMatchObject({ ok: true, added: 2 });
    const r = await importSchwabCsv('b.csv', csv.replace(',,,100', ',,,100.00').replace(',30,,-30', ',30.00,,-30.00'), 'schwab');
    const entries = (await getLedger('schwab')).entries;
    expect(r).toMatchObject({ ok: true, added: 0 });
    expect(entries).toHaveLength(2);
});
it('D13 a positive cash amount on a Buy must not increase spendable cash', async () => {
    const r = await importSchwabCsv('bad.csv', csv.replace(',-30', ',30'), 'schwab');
    const g = await getOrderGuide('AAA');
    expect(r.ok).toBe(false);
    expect(g.cashCents ?? 0).toBeLessThanOrEqual(10000);
});
it('D14 a sell without a recorded holding must not create both a short position and a flat holding with realized profit', async () => {
    const r = await addManualFill({ account: 'schwab', date: '2025-01-02', symbol: 'AAA', qty: -1, price: 100, fees: '0', note: 'synthetic sell' });
    expect(r.ok).toBe(false);
    expect((await getLedger('schwab')).entries).toHaveLength(0);
});
it('D15 a filled sale awaiting cash settlement must reduce shares but not increase spendable cash', async () => {
    const day = nowInNewYork().date;
    const mmddyyyy = (iso: string) => iso.slice(5, 7) + '/' + iso.slice(8, 10) + '/' + iso.slice(0, 4);
    const sell = mmddyyyy(addDays(day, 1)) + ' as of ' + mmddyyyy(day) + ',Sell,AAA,Fund,1,40,,40';
    const r = await importSchwabCsv('settlement.csv', csv + '\n' + sell, 'schwab');
    expect(r).toMatchObject({ ok: true, added: 3 });
    const view = await getLedger('schwab');
    const guide = await getOrderGuide('AAA');
    const annual = await readAnnualEntries(user);
    expect(annual.filter(e => e.kind === 'fill')).toHaveLength(2);
    expect(view.receivableCents).toBe(4000);
    expect(valueLedger(view.entries, {}).totals.accountValueCents).toBe(11000);
    expect([view.holdings.positions.AAA ?? 0, guide.cashCents]).toEqual([0, 7000]);
});
it('D16 deleting a mistaken manual buy should remove its derived off-plan flag', async () => {
    const r = await addManualFill({ account: 'schwab', date: '2026-12-15', symbol: 'AAA', qty: 1, price: 10, fees: '0' });
    expect(r).toMatchObject({ ok: true });
    const id = (await getLedger('schwab')).entries[0].id;
    const query = { userId: user, type: 'off_plan_fill', ref: id };
    await syncOffPlanFills(user);
    expect(await col('behavior_events').countDocuments(query)).toBe(1);
    expect(await deleteManualEntry('fill', id)).toEqual({ ok: true });
    await syncOffPlanFills(user);
    const remaining = await col('behavior_events').countDocuments(query);
    expect(remaining).toBe(0);
});
it('D16 future-dated buys must not register as completed off-plan actions', async () => {
    const r = await importSchwabCsv('future.csv', csv.replace('01/03/2025', '01/03/2099'), 'schwab');
    expect(r).toMatchObject({ ok: true, added: 2 });
    await syncOffPlanFills(user);
    const n = await col('behavior_events').countDocuments({ userId: user, type: 'off_plan_fill' });
    expect(n).toBe(0);
});
it('D17 a failed cash write must not publish an apparently complete, current import', async () => {
    expect(await importSchwabCsv('old.csv', [header, deposit].join('\n'), 'schwab')).toMatchObject({ ok: true, added: 1 });
    await col('ledger_imports').updateMany({ userId: user }, { $set: { createdAt: new Date(Date.now() - 60 * 86400000) } });
    expect((await getOrderGuide('AAA')).importState.state).toBe('stale');
    const failure = vi.spyOn(cashFlowModel(mongoose), 'insertMany').mockRejectedValueOnce(new Error('synthetic cash write interrupted'));
    const r = await importSchwabCsv('batch.csv', [header, buy, '01/06/2025,MoneyLink Transfer,,Transfer,,,,-40'].join('\n'), 'schwab');
    expect(failure).toHaveBeenCalledOnce();
    const v = await getLedger('schwab'), g = await getOrderGuide('AAA');
    expect(r.ok).toBe(false);
    expect(g.failed).toBe(true);
    expect(v.incompleteImport).toBe(true);
    expect(await readAnnualEntries(user)).toHaveLength(1);
    expect((await getCycleReview()).rows).toHaveLength(0);
    expect(await readHoldingStart(user, 'AAA')).toBeNull();
    expect((await resolveSource(user, { kind: 'held' }, 'power')).symbols).toEqual([]);
    expect(v.entries).toHaveLength(1);
    const retry = await importSchwabCsv('batch.csv', [header, buy, '01/06/2025,MoneyLink Transfer,,Transfer,,,,-40'].join('\n'), 'schwab');
    expect(retry.ok).toBe(true);
    expect((await getOrderGuide('AAA')).cashCents).toBe(3000);
    expect(await readAnnualEntries(user)).toHaveLength(3);
    expect(await readHoldingStart(user, 'AAA')).toBe('2025-01-03');
    expect((await resolveSource(user, { kind: 'held' }, 'power')).symbols).toEqual(['AAA']);
    expect((await getLedger('schwab')).entries).toHaveLength(3);
});
it('D18 a missing USD ending balance must not produce a verified zero-cash statement', async () => {
    const xml = '<FlexQueryResponse><FlexStatements><FlexStatement accountId="SIM" toDate="20261221"><OpenPositions/><CashReport><CashReportCurrency currency="USD" levelOfDetail="CURRENCY" /></CashReport><Transfers/><CorporateActions/></FlexStatement></FlexStatements></FlexQueryResponse>';
    await runIbkrSync(user, { fileName: 'no-balance.xml', xml });
    const v = await getLedger('ibkr');
    expect(v.reconcile?.ok).not.toBe(true);
});

it('matches pre-upgrade Schwab refs by occurrence without losing a second real fill', async () => {
    await importSchwabCsv('old.csv', csv, 'schwab');
    await col('ledger_fills').updateOne({ userId: user }, { $set: { sourceRef: 'portfolio:schwab:schwab:' + 'a'.repeat(32) + '#1' } });
    const expanded = [csv, buy].join('\n').replaceAll(',30,,-30', ',30.00,,-30.00');
    expect(await importSchwabCsv('full.csv', expanded, 'schwab')).toMatchObject({ ok: true, added: 1 });
    expect(await importSchwabCsv('again.csv', expanded, 'schwab')).toMatchObject({ ok: true, added: 0 });
    expect((await getLedger('schwab')).holdings.positions.AAA).toBe(2);
});

it('a later purchase does not supply missing opening shares for an earlier sale', async () => {
    const file = [header, '01/02/2025,Sell,AAA,Fund,1,40,,40', buy].join('\n');
    expect(await importSchwabCsv('short.csv', file, 'schwab')).toMatchObject({ ok: true });
    expect((await getLedger('schwab')).missingBasis).toEqual(['AAA']);
    expect((await getOrderGuide('AAA')).failed).toBe(true);
    await importSchwabCsv('opening.csv', [header, buy.replace('01/03/2025', '12/31/2024')].join('\n'), 'schwab');
    expect((await getOrderGuide('AAA')).cashCents).toBe(-2000);
});

it('a missing bound portfolio cannot silently redirect an uploaded Flex report', async () => {
    await col('ibkr_connections').insertOne({ userId: user, portfolioId: 'unavailable' });
    expect(await ibkrPortfolioId(user)).toBeNull();
    expect((await runIbkrSync(user, upload('netCash="-101"'))).ok).toBe(false);
    expect((await getLedger('ibkr')).entries).toHaveLength(0);
});

it('rejects a conflicting amount for an existing Flex trade ID', async () => {
    await runIbkrSync(user, upload('netCash="-101"'));
    expect((await runIbkrSync(user, upload('netCash="-100"'))).ok).toBe(false);
    expect((await getLedger('ibkr')).holdings.cashCents).toBe(-10100);
});

it('an ambiguous commission or malformed net cash cannot book a Flex trade', async () => {
    for (const attr of ['netCash="-1,01"', 'netCash="--101"']) {
        expect((await runIbkrSync(user, upload(attr))).ok).toBe(false);
    }
    const file = upload('');
    file.xml = file.xml.replace('ibCommission="-1"', 'ibCommission="1,2"');
    expect((await runIbkrSync(user, file)).ok).toBe(false);
    expect((await getLedger('ibkr')).entries).toHaveLength(0);
});
