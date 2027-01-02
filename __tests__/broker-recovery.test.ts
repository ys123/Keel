import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { ensurePortfolios } from '@/lib/portfolio';
import { valueLedger } from '@/lib/ledger/value';
import { investedCost } from '@/lib/stock-plan';
import { confirmImportReview, importSchwabCsv, getLedger, saveStatement, setActionRule } from '@/lib/actions/ledger.actions';
import { getOrderGuide } from '@/lib/actions/order-settings.actions';
import { runIbkrSync } from '@/lib/ibkr/sync';
import { accountCash } from '@/lib/ledger/account-cash';
import { ledgerImportModel } from '@/database/models/ledger.model';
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
const buy = (p = 50) => '<Trade tradeID="T" symbol="AAA" tradeDate="20261218" buySell="BUY" assetCategory="STK" currency="USD" quantity="2" tradePrice="' + p + '" netCash="-' + (p * 2) + '" ibCommission="0"/>';
const sale = (d: string) => '<Trade tradeID="S" symbol="AAA" tradeDate="20261221" buySell="SELL" assetCategory="STK" currency="USD" quantity="-1" tradePrice="75" netCash="75" ibCommission="0" settleDateTarget="' + d + '"/>';
const report = (trades: string, cash = funding) => ({ fileName: 'f.xml', xml: '<FlexQueryResponse><FlexStatements><FlexStatement accountId="SIM" toDate="20261222"><Trades>' + trades + '</Trades><CashTransactions>' + cash + '</CashTransactions><Transfers/><CorporateActions/></FlexStatement></FlexStatements></FlexQueryResponse>' });
const available = () => accountCash(mongoose, user, 'ibkr', day).then(x => x.cash).catch(() => null);
const csv = (...s: string[]) => importSchwabCsv('sim.csv', [header, ...s].join('\n'), 'schwab');
const top = '12/18/2026,MoneyLink Transfer,,Fund,,,,100';
const extra = (trades: string, section: string) => {
    const f = report(trades);
    f.xml = f.xml.replace('<CorporateActions/>', section + '<CorporateActions/>');
    return runIbkrSync(user, f);
};
const fee = (id: string) => '<CashTransaction transactionID="' + id + '" dateTime="20261221" type="Other Fees" amount="-25"/>';
const snap = (qty: number, cash: number, settled: number) =>
    '<OpenPositions><OpenPosition symbol="AAA" position="' + qty + '"/></OpenPositions>' +
    '<CashReport><CashReportCurrency currency="USD" endingCash="' + cash + '" endingSettledCash="' + settled + '"/></CashReport>';

it('R01 rejects a truncated XML prefix before writing, then accepts the complete file once', async () => {
    const full = report('', funding + fee('F'));
    const cut = { ...full, xml: full.xml.slice(0, full.xml.indexOf('transactionID="F"')) };
    expect((await runIbkrSync(user, cut)).ok).toBe(false);
    expect((await getLedger('ibkr')).entries).toHaveLength(0);
    await runIbkrSync(user, report(''));
    expect(await available()).toBeNull();
    await runIbkrSync(user, full);
    expect(await available()).toBe(47500);
    expect(await runIbkrSync(user, full)).toMatchObject({ ok: true, added: 0 });
});

it.each([
    ['trade', buy().replace('tradeID="T"', ''), buy()],
    ['reinvestment', buy().replace('tradePrice="50"', 'notes="R"'), buy().replace('tradeID', 'notes="R" tradeID')],
    ['transfer', '<Transfer currency="USD" direction="OUT" date="20261221" cashTransfer="-125"/>',
        '<Transfer transactionID="X" currency="USD" direction="OUT" date="20261221" cashTransfer="-125"/>'],
])('R02 blocks stale balances on a rejected %s and requires the corresponding correction', async (kind, bad, good) => {
    await runIbkrSync(user, report(''));
    expect((await extra('', bad)).ok).toBe(false);
    await runIbkrSync(user, report(''));
    expect(await available()).toBeNull();
    await extra('', good);
    expect(await available()).toBe(kind === 'transfer' ? 37500 : 40000);
});

it('R02 rejects an incomplete Schwab debit and never restores credit on an unrelated replay', async () => {
    await csv(top);
    const debit = '12/21/2026,Buy,QQQI,Fund,1,92,,-92';
    expect((await csv(top, debit.replace('1,92', '1,'))).ok).toBe(false);
    await csv(top);
    expect((await getOrderGuide('QQQI')).failed).toBe(true);
    await csv(debit, top);
    expect((await getOrderGuide('QQQI')).cashCents).toBe(800);
});

it('R03 two rejected fees need both corrections, even in reversed order', async () => {
    const both = fee('B') + fee('C');
    await runIbkrSync(user, report('', funding + both.replaceAll(' dateTime="20261221"', '')));
    await runIbkrSync(user, report('', funding + fee('B')));
    expect(await available()).toBeNull();
    await runIbkrSync(user, report('', funding + fee('C') + fee('B')));
    expect(await available()).toBe(45000);
});

it('R03 old twins and repeated executions cannot satisfy two anonymous debits', async () => {
    const base = funding + fee('old');
    await runIbkrSync(user, report('', base));
    await runIbkrSync(user, report('', base + fee('') + fee('')));
    await runIbkrSync(user, report('', base + fee('new') + fee('new')));
    expect(await available()).toBeNull();
    await runIbkrSync(user, report('', base + fee('new') + fee('other')));
    expect(await available()).toBe(42500);
});

it('R03 manual resolution requires a fresh complete match for the same portfolio', async () => {
    await extra(buy(), fee('').replace(' dateTime="20261221"', ''));
    const id = (await getLedger('ibkr')).reviewItems![0].id;
    expect(await confirmImportReview('schwab', id)).toBe(false);
    expect(await confirmImportReview('ibkr', id)).toBe(false);
    await extra(buy(), fee('B') + snap(2, 375, 374));
    expect(await confirmImportReview('ibkr', id)).toBe(false);
    await extra(buy(), fee('B') + snap(2, 375, 375));
    expect(await available()).toBeNull();
    expect(await confirmImportReview('ibkr', id)).toBe(true);
    expect(await available()).toBe(37500);
    expect(await confirmImportReview('ibkr', id)).toBe(false);
    expect((await ledgerImportModel(mongoose).findById(id))?.reviewedAt).toBeTruthy();
});

it('R04 reconciles trade, settled and spendable cash separately on the same statement', async () => {
    const rows = buy().replace('tradeID', 'settleDateTarget="20261223" tradeID') + sale('20261223');
    await extra(rows, snap(1, 475, 500));
    const ledger = await getLedger('ibkr');
    expect(ledger.reconcile).toMatchObject({ ok: true, cash: { ledger: 47500 }, settled: { ledger: 50000 } });
    expect(await available()).toBe(40000);
    expect((await accountCash(mongoose, user, 'ibkr', '2026-12-23')).cash).toBe(47500);
});

it('R04 missing settlement information cannot release a lower explicit settled balance', async () => {
    await extra(buy() + sale(''), snap(1, 475, 400));
    expect(await available()).toBeNull();
    expect((await getLedger('ibkr')).reconcile?.settled?.diff).toBe(7500);
    await extra(buy() + sale('20261223'), snap(1, 475, 400));
    expect(await available()).toBe(40000);
});

it('R05 keeps each half of an incomplete snapshot, including an explicit zero', async () => {
    await extra(buy(), '<CashReport><CashReportCurrency currency="USD" endingCash="300"/></CashReport>');
    expect((await getLedger('ibkr')).reconcile).toMatchObject({ ok: false, missingPositions: true, cash: { diff: 10000 } });
    expect(await available()).toBeNull();
    await extra(buy(), '<OpenPositions><OpenPosition symbol="AAA" position="0"/></OpenPositions>');
    expect((await getLedger('ibkr')).reconcile).toMatchObject({ ok: false, missingCash: true, positions: [{ diff: 2 }] });
    expect(await available()).toBeNull();
    await extra(buy(), snap(2, 400, 400));
    expect(await available()).toBe(40000);
});

it('R06 conflicting USD sale cannot increase the ledger, signed correction debits once', async () => {
    const fx = '<Trade assetCategory="CASH" symbol="USD.HKD" tradeID="FX" currency="HKD" tradeDate="20261221" buySell="SELL" quantity="100" proceeds="780"/>';
    await runIbkrSync(user, report(buy()));
    expect((await runIbkrSync(user, report(buy() + fx))).ok).toBe(false);
    expect(await available()).toBeNull();
    expect((await getLedger('ibkr')).holdings.cashCents).toBe(40000);
    await runIbkrSync(user, report(buy() + fx.replace('quantity="100"', 'quantity="-100"')));
    expect(await available()).toBe(30000);
});

it.each([true, false])('R07 uses broker timestamps across legacy replay, sell first = %s', async first => {
    const sold = sale('20261221');
    const bought = buy(100).replace('20261218', '20261221').replace('tradeID="T"', 'tradeID="B"');
    await runIbkrSync(user, report(buy() + bought + sold));
    expect((await getLedger('ibkr')).estimatedCost).toEqual(['AAA']);
    const at = (row: string, early: boolean) => row.replace('tradeID=', 'dateTime="20261221;' + (early ? '100000' : '151000') + '" tradeID=');
    await runIbkrSync(user, report(buy() + at(bought, !first) + at(sold, first)));
    const l = await getLedger('ibkr');
    expect(l.estimatedCost).toBeUndefined();
    const plan = l.entries.flatMap(e => e.kind === 'fill' ? [{ ...e, date: e.effectiveDate }] : []);
    expect(investedCost(plan)).toBe(first ? 25000 : 22500);
    expect(valueLedger(l.entries, {}).positions[0].realizedCents).toBe(first ? 2500 : 0);
});

it.each(['same', 'distinct'] as const)('R08 confirms overlapping credits as %s, preserves the choice on reimport', async choice => {
    await csv(top);
    const renamed = top.replace('Fund', 'Bank confirmation');
    const test = await csv(renamed);
    if (test.ok || test.error !== 'creditReview') throw Error('review not requested');
    expect((await getOrderGuide('QQQI')).failed).toBe(true);
    const apply = (token: string) => importSchwabCsv('t.csv', header + '\n' + renamed, 'schwab', { token, choices: [choice] });
    expect((await apply('wrong')).ok).toBe(false);
    expect((await apply(test.token)).ok).toBe(true);
    expect(await csv(renamed)).toMatchObject({ ok: true, added: 0 });
    expect((await getOrderGuide('QQQI')).cashCents).toBe(choice === 'same' ? 10000 : 20000);
});

it('R08 preserves two independent credits together in a single file', async () => {
    const renamed = top.replace('Fund', 'Second');
    await csv(top, renamed);
    expect((await getOrderGuide('QQQI')).cashCents).toBe(20000);
});

it('R09 one cent blocks both the monthly indicator and the order', async () => {
    await csv(top);
    await saveStatement({ asOf: day, cash: '99.99', positions: [], cashOnly: true, account: 'schwab' });
    expect(await getLedger('schwab')).toMatchObject({ reconciledThisMonth: false, reconcile: { ok: false, cash: { diff: 1 } } });
    expect((await getOrderGuide('QQQI')).reconciliationConflict).toBe(true);
});

it('R04 newer statements without settled cash cannot clear a known settlement difference', async () => {
    await extra(buy() + sale(''), snap(1, 475, 400));
    vi.setSystemTime(new Date('2026-12-23T20:00Z'));
    const data = snap(1, 475, 475);
    const next = (section: string) => {
        const f = report(buy() + sale(''));
        f.xml = f.xml.replace('toDate="20261222"', 'toDate="20261223"').replace('<CorporateActions/>', section);
        return runIbkrSync(user, f);
    };
    await next(data.replace('endingSettledCash="475"', ''));
    expect((await accountCash(mongoose, user, 'ibkr', '2026-12-23')).cash).toBeNull();
    expect((await getLedger('ibkr')).reconcile?.settled).toMatchObject({ asOf: day, diff: 7500 });
    await next(data);
    expect((await accountCash(mongoose, user, 'ibkr', '2026-12-23')).cash).toBe(47500);
});

it('R03 one new fee cannot clear two anonymous failures across different uploads', async () => {
    for (const label of ['first', 'second']) {
        await runIbkrSync(user, report('', funding + fee('').replace('amount=', 'description="' + label + '" amount=')));
    }
    const corrected = report('', funding + fee('C'));
    await runIbkrSync(user, corrected);
    await runIbkrSync(user, corrected);
    expect(await available()).toBeNull();
    expect(await runIbkrSync(user, report('', funding + fee('C') + fee('F2')))).toMatchObject({ ok: true, added: 1 });
    expect(await available()).toBe(45000);
});

it('R02 old Schwab transactions are not evidence of a new debit', async () => {
    const debit = '12/21/2026,Buy,QQQI,one,1,40,,-40';
    await csv(top, debit);
    await csv(debit.replace('one,1,40', 'other,1,'));
    await csv(debit);
    expect((await getOrderGuide('QQQI')).cashCents).toBeNull();
    await csv(debit.replace('one', 'other'));
    expect((await getOrderGuide('QQQI')).cashCents).toBe(2000);
});

it('distinguishes a complete relabelled export from an ambiguous execution on its own', async () => {
    const fill = '12/21/2026,Buy,ZZZ,original,2,15,,-30';
    expect(await csv(top, fill)).toMatchObject({ added: 2 });
    const renamed = fill.replace('original', 'reissued');
    expect(await csv(renamed, top.replace('Fund', 'ACH'))).toMatchObject({ ok: true, added: 0, skipped: 2 });
    expect((await getOrderGuide('QQQI')).cashCents).toBe(7000);
    const other = fill.replace('original', 'independent');
    const result = await csv(other);
    if (result.ok || result.error !== 'creditReview') throw Error('expected review');
    expect((await getOrderGuide('QQQI')).cashCents).toBeNull();
    const accepted = await importSchwabCsv('sim.csv', header + '\n' + other, 'schwab', { token: result.token, choices: ['distinct'] });
    expect(accepted).toMatchObject({ added: 1 });
    expect((await getOrderGuide('QQQI')).cashCents).toBe(4000);
});

it('resolves only unclassified occurrences alongside an older deposit, then reclassifies in place', async () => {
    const journal = '12/21/2026,Journal,,sample,,,,20';
    await csv(top);
    expect(await csv(top, journal)).toMatchObject({ error: 'unknownActions' });
    await setActionRule('Journal', 'other');
    expect(await csv(top, journal)).toMatchObject({ added: 1, skipped: 1 });
    expect((await getOrderGuide('QQQI')).cashCents).toBe(12000);
    await setActionRule('Journal', 'deposit');
    expect(await csv(top, journal)).toMatchObject({ added: 0, updated: 1 });
    expect((await getOrderGuide('QQQI')).cashCents).toBe(12000);
});

it('books a zero-cash share distribution once and preserves both real occurrences', async () => {
    const shares = '12/21/2026,Stock Dividend,ZZZ,bonus,0.125,,,0';
    await csv(top, shares, shares);
    expect(await csv(shares, shares, top)).toMatchObject({ added: 0, skipped: 3 });
    const ledger = await getLedger('schwab');
    expect(ledger.holdings).toMatchObject({ cashCents: 10000, positions: { ZZZ: 0.25 } });
});

it('flags missing reinvestment codes and quarantines a materially inconsistent dollar trade', async () => {
    const invalid = report(buy().replace('netCash="-100"', 'netCash="-150"'));
    expect((await runIbkrSync(user, invalid)).ok).toBe(false);
    expect(await available()).toBeNull();
    const recovered = await runIbkrSync(user, report(buy()));
    expect(recovered).toMatchObject({ ok: true, warnings: expect.arrayContaining([expect.stringMatching(/Notes/)]) });
    expect(await available()).toBe(40000);
});

it('remembers scope changes on manual Flex uploads without persisting raw identifiers', async () => {
    expect((await runIbkrSync(user, report(''))).ok).toBe(true);
    const changed = report('');
    changed.xml = changed.xml.replace('accountId="SIM"', 'accountId="SIM-OTHER"');
    const warning = expect.stringMatching(/account list changed/);
    expect(await runIbkrSync(user, changed)).toMatchObject({ ok: true, warnings: expect.arrayContaining([warning]) });
    expect(await runIbkrSync(user, changed)).toMatchObject({ ok: true, warnings: expect.not.arrayContaining([warning]) });
    expect(JSON.stringify(await ledgerImportModel(mongoose).find({ userId: user }).lean())).not.toContain('SIM-OTHER');
});

it('compares the net debit after USD tax without treating tax as a trade mismatch', async () => {
    const full = report(buy().replace('netCash="-100"', 'netCash="-102" taxes="-2" notes=""'));
    expect(await runIbkrSync(user, full)).toMatchObject({ ok: true, warnings: [] });
    expect(await available()).toBe(39800);
});

it('attributes a late withholding debit only once across the opening boundary', async () => {
    await csv(top, '12/18/2026,Non-Qualified Div,AAA,pay,,,,5', '12/21/2026 as of 12/18/2026,NRA Tax Adj,AAA,tax,,,,-1');
    const balance = await accountCash(mongoose, user, 'schwab', day, { start: '2026-12-21', month: '2026-12-01' });
    expect(balance).toMatchObject({ cash: 10400, opening: { dividends: 500 } });
});
