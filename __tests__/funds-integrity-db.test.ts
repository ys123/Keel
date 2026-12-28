import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { ensurePortfolios } from '@/lib/portfolio';
import { ledgerVersion, ledgerWrite, LedgerChanged } from '@/lib/ledger/revision';
import { importSchwabCsv, getLedger, saveStatement } from '@/lib/actions/ledger.actions';
import { getOrderGuide } from '@/lib/actions/order-settings.actions';
import { runIbkrSync } from '@/lib/ibkr/sync';
import { accountCash } from '@/lib/ledger/account-cash';
import { fillModel, cashFlowModel, ledgerImportModel } from '@/database/models/ledger.model';
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/cache', () => ({ revalidatePath: () => { } }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'audit', requireUserIdForRead: async () => 'audit' }));
vi.mock('@/lib/ledger/prices', () => ({ getLedgerPrices: async (symbols: string[]) => ({ prices: Object.fromEntries(symbols.map(s => [s, 100])) }) }));
vi.mock('@/lib/rate-limit', () => ({ isRateLimited: async () => false }));
vi.mock('@/lib/market/base-rates', () => ({ getBaseRates: async () => null }));
const user = 'audit';
const header = 'Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount';
beforeAll(startMemoryDb, 120000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T20:00:00Z'));
    await clearMemoryDb();
    await ensurePortfolios(user);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const day = '2026-12-22';
const funding = '<CashTransaction currency="USD" dateTime="20261217" transactionID="D" type="Deposits/Withdrawals" amount="500"/>';
const buy = (p = 50) => '<Trade tradeID="T" notes="" symbol="AAA" tradeDate="20261218" buySell="BUY" assetCategory="STK" currency="USD" quantity="2" tradePrice="' + p + '" netCash="-' + (p * 2) + '" ibCommission="0"/>';
const sale = (d: string) => '<Trade tradeID="S" symbol="AAA" tradeDate="20261221" buySell="SELL" assetCategory="STK" currency="USD" quantity="-1" tradePrice="75" netCash="75" ibCommission="0" settleDateTarget="' + d + '"/>';
const report = (trades: string, cash = funding) => ({ fileName: 'f.xml', xml: '<FlexQueryResponse><FlexStatements><FlexStatement accountId="SIM" toDate="20261222"><Trades>' + trades + '</Trades><CashTransactions>' + cash + '</CashTransactions><Transfers/><CorporateActions/></FlexStatement></FlexStatements></FlexQueryResponse>' });
const available = () => accountCash(mongoose, user, 'ibkr', day).then(x => x.cash).catch(() => null);
const csv = (...s: string[]) => importSchwabCsv('sim.csv', [header, ...s].join('\n'), 'schwab');
const top = '12/18/2026,MoneyLink Transfer,,Fund,,,,100';
const more = '12/21/2026,MoneyLink Transfer,,Fund,,,,500';
const fill = '12/21/2026,Buy,QQQI,Fund,8,60,,-480';

it('blocks a guide that reads old fills and new cash even with a matched closing statement', async () => {
    expect((await csv(top)).ok).toBe(true);
    expect((await getOrderGuide('QQQI')).cashCents).toBe(10000);
    const F = fillModel(mongoose), C = cashFlowModel(mongoose);
    const trades = F.aggregate.bind(F), flows = C.aggregate.bind(C);
    let release!: () => void;
    const imported = new Promise<void>(r => { release = r; });
    // Force a complete import and statement write in the gap between queries.
    vi.spyOn(F, 'aggregate').mockImplementationOnce(((...args: Parameters<typeof trades>) =>
        trades(...args).exec().then(async rows => {
            try {
                await csv(more, '12/21/2026,Buy,QQQI,Fund,10,58,,-580');
                await saveStatement({ cash: '20', positions: [{ symbol: 'QQQI', qty: '10' }], account: 'schwab', asOf: day });
                return rows;
            } finally { release(); }
        })) as never);
    vi.spyOn(C, 'aggregate').mockImplementationOnce(((...args: Parameters<typeof flows>) =>
        imported.then(() => flows(...args).exec())) as never);
    expect(await getOrderGuide('QQQI')).toMatchObject({ failed: true, cashCents: null });
    expect((await getOrderGuide('QQQI')).cashCents).toBe(2000);
    expect((await getLedger('schwab')).reconcile?.ok).toBe(true);
});

it('defers a credit when Flex postpones settlement and rejects a stale replay until corrected', async () => {
    const early = report(buy() + sale('20261221')), late = report(buy() + sale('20261224'));
    expect((await runIbkrSync(user, early)).ok).toBe(true);
    expect(await available()).toBe(47500);
    expect((await runIbkrSync(user, late)).ok).toBe(true);
    expect(await available()).toBe(40000);
    const change = await ledgerImportModel(mongoose).findOne({ 'settlementChanges.sourceRef': 'ibkr:trade:S' }).lean();
    expect(change?.settlementChanges).toEqual([{ sourceRef: 'ibkr:trade:S', from: '2026-12-21', to: '2026-12-24' }]);
    expect(change?.warnings).toEqual([]);
    expect((await accountCash(mongoose, user, 'ibkr', '2026-12-24')).cash).toBe(47500);
    expect((await runIbkrSync(user, early)).ok).toBe(false);
    expect(await available()).toBeNull();
    expect((await runIbkrSync(user, late)).ok).toBe(true);
    expect(await available()).toBe(40000);
});

it.each([50, 55])('compares the winning trade after concurrent inserts with price %i', async p => {
    const imports = ledgerImportModel(mongoose), create = imports.create.bind(imports);
    let arrivals = 0, release!: () => void;
    const ready = new Promise<void>(r => { release = r; });
    vi.spyOn(imports, 'create').mockImplementation((async (doc: object) => {
        if (++arrivals === 2) release();
        await ready;
        return create(doc);
    }) as never);
    const results = await Promise.all([50, p].map(price => runIbkrSync(user, report(buy(price)))));
    expect(await fillModel(mongoose).countDocuments()).toBe(1);
    expect(await cashFlowModel(mongoose).countDocuments()).toBe(1);
    expect(results.filter(r => r.ok)).toHaveLength(p === 50 ? 2 : 1);
    expect(await available()).toBe(p === 50 ? 40000 : null);
}, 15000);

it.each(['transactionID="B"', 'dateTime="20261221"', 'amount="-25"'])('requires a corrected fee after a missing %s', async field => {
    const fee = '<CashTransaction currency="USD" dateTime="20261221" transactionID="B" levelOfDetail="DETAIL" type="Other Fees" amount="-25"/>';
    expect((await runIbkrSync(user, report(buy()))).ok).toBe(true);
    expect(await runIbkrSync(user, report(buy(), funding + fee.replace(field, '')))).toMatchObject({ ok: false, error: 'invalidCash' });
    expect(await available()).toBeNull();
    await runIbkrSync(user, report(buy()));
    expect(await available()).toBeNull();
    expect((await runIbkrSync(user, report(buy(), funding + fee))).ok).toBe(true);
    expect(await available()).toBe(37500);
});

it('recovers interrupted CSV imports with the same multiset of rows in any order, never a subset', async () => {
    expect((await csv(top.replace('100', '1000'))).ok).toBe(true);
    vi.spyOn(cashFlowModel(mongoose), 'insertMany').mockRejectedValueOnce(new Error('simulated interruption'));
    expect((await csv(more, fill, fill)).ok).toBe(false);
    await csv(more, fill);
    expect((await getOrderGuide('QQQI')).failed).toBe(true);
    expect((await csv(fill, fill, more)).ok).toBe(true);
    expect((await getLedger('schwab')).entries).toHaveLength(4);
    expect((await getLedger('schwab')).incompleteImport).toBeFalsy();
    expect((await getOrderGuide('QQQI')).cashCents).toBe(54000);
});

it('only accepts an order mark against the observed portfolio revision, even on first write', async () => {
    const mark = vi.fn(async () => true);
    const version = () => ledgerVersion(mongoose, user, 'schwab');
    const start = await version();
    expect(await ledgerWrite(mongoose, user, 'schwab', mark, start)).toBe(true);
    await expect(ledgerWrite(mongoose, user, 'schwab', mark, start)).rejects.toBeInstanceOf(LedgerChanged);
    const seen = await version();
    await ledgerWrite(mongoose, user, 'schwab', async () => {
        await ledgerWrite(mongoose, user, 'schwab', async () => undefined);
        await expect(version()).rejects.toBeInstanceOf(LedgerChanged);
        expect(await ledgerVersion(mongoose, user, 'ibkr')).toBe(0);
    });
    await expect(ledgerWrite(mongoose, user, 'schwab', mark, seen)).rejects.toBeInstanceOf(LedgerChanged);
    expect(mark).toHaveBeenCalledTimes(1);
    expect(await ledgerWrite(mongoose, user, 'schwab', mark, await version())).toBe(true);
});
