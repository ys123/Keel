// Adapted from the supplied dividend-live cases. Require the hand calculation.
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { ensurePortfolios } from '@/lib/portfolio';
import { importSchwabCsv, getLedger, saveStatement } from '@/lib/actions/ledger.actions';
import { updatePortfolio } from '@/lib/actions/portfolio.actions';
import { getOrderGuide } from '@/lib/actions/order-settings.actions';
import { cardGate } from '@/lib/order-guard';
import { orderBudget } from '@/lib/order-budget';
import { orderFor } from '@/lib/order-calc';
import { orderCycle } from '@/lib/boundary';
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/cache', () => ({ revalidatePath: () => { } }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'audit', requireUserIdForRead: async () => 'audit' }));
vi.mock('@/lib/ledger/prices', () => ({ getLedgerPrices: async () => ({ prices: { QQQI: 50 } }) }));
vi.mock('@/lib/rate-limit', () => ({ isRateLimited: async () => false }));
vi.mock('@/lib/market/base-rates', () => ({ getBaseRates: async () => null }));
const header = 'Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount';
const day = '2026-12-09';
beforeAll(startMemoryDb, 120000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(day + 'T14:00:00Z'));
    await clearMemoryDb();
    await ensurePortfolios('audit');
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const prior = '12/08/2026', same = '12/09/2026', crossing = same + ' as of ' + prior;
const rows = [
    { tag: 'prior', date: prior, spent: 70, base: 1200 },
    { tag: 'same', date: same, spent: 70, base: 1200 },
    { tag: 'cross', date: crossing, spent: 70, base: 1200 },
    { tag: 'cross-tight', date: crossing, spent: 70, base: 1000 },
    { tag: 'remaining-40', date: same, spent: 30, base: 1200 },
    { tag: 'pending-70', date: same, spent: 0, base: 1200 },
];
const cases = rows.flatMap(r => (['cash','dca','drip'] as const).map(mode => ({ ...r, mode })));
it.each(cases)('dividend $mode $tag', async ({ mode, date, spent, base }) => {
    expect(await updatePortfolio('schwab', { name: 'ETF', source: 'schwab_csv', role: 'etf', rolloverMode: 'off', reinvestmentMode: mode, cashReserveCents: 0 })).toEqual({ ok: true });
    const csv = [header, '11/03/2026,MoneyLink Transfer,,Transfer,,,,' + (5000 + base), '11/04/2026,Buy,QQQI,ETF,100,50,,-5000',
        date + ',Reinvest Dividend,QQQI,ETF,,,,100', date + ',NRA Tax Adj,QQQI,ETF,,,,-30',
        ...(spent ? [date + ',Reinvest Shares,QQQI,ETF,' + (spent/50) + ',50,,-' + spent] : [])].join('\n');
    expect(await importSchwabCsv('reinvest.csv', csv, 'schwab')).toMatchObject({ok:true, added: spent ? 5 : 4});
    const cash = base + 70 - spent, qty = 100 + spent/50;
    expect(await saveStatement({ account: 'schwab', asOf: day, cash: String(cash), positions: [{symbol:'QQQI',qty:String(qty)}] })).toEqual({ok:true});
    const view = await getLedger('schwab');
    expect(view.reconcile?.ok).toBe(true);
    const guide = await getOrderGuide('QQQI');
    expect(guide.failed).toBeFalsy();
    expect(guide).toMatchObject({next:day,cashCents:cash*100,filled:false,placed:false,reinvestmentMode:mode,importState:{state:'ok'}});
    const closed = new Set<string>();
    const cycle=orderCycle(day,closed,[],{})!;
    const b=orderBudget({cycle,closed,funding:[],choices:{},ledger:guide,monthly:()=>100000,cap:5025,override:()=>null,ladder:false,verified:false});
    const order=orderFor(b.amount,5000,'whole',.005);
    const n=order.ok && order.mode==='whole' ? order.n : 0;
    const gate=cardGate({importState:guide.importState,cashCents:guide.cashCents,reservedCents:order.ok?order.reserved:0});
    const actual={credit:b.dividendCredit,reserve:b.dividendReserve+b.priorDrip,available:b.available,amount:b.amount,n};
    const net=(70-spent)*100;
    const expected={credit:mode==='dca'?net:0,reserve:mode==='drip'?net:0,available:100000+(mode==='dca'?net:0),amount:20000+(mode==='dca'?net/5:0),n:mode==='dca' && net>0?4:3};
    expect(gate).toBeNull();
    expect(b.done).toBe(false);
    expect(actual).toEqual(expected);
});

import { payoutProjection } from '@/lib/ledger/payout-budget';
it('never uses a debit from a second security to settle an unrelated payout', () => {
    const a = {symbol:'AAA', effectiveDate: day, type:'distribution', amountCents: 900};
    const debit = { ...a, symbol:'BBB', amountCents:-900 };
    expect(payoutProjection([a], [debit], day, day, day, true).uncertain).toBe(900);
    expect(payoutProjection([a, a], [{...debit,symbol:'AAA'}],day,day,day,true).uncertain).toBe(900);
});
it('restores only the prepaid part and makes a later refund available only on posting', () => {
    const a = {symbol:'AAA', effectiveDate:'2026-12-08', postedDate: day,type:'distribution',amountCents:10000};
    const tax = {...a,type:'other',action:'NRA Tax Adj',amountCents:-3000};
    const refund = {...tax,postedDate:'2027-01-05',amountCents:1000};
    const d = [{...a,amountCents:-1000},{...a,amountCents:-2000}];
    const v = (date:string) => payoutProjection([a,tax,refund],d,day,'2026-11-09',date,true);
    expect(v(day)).toEqual({openingDelta:3000,credits:[{date:day,amount:4000}],uncertain:0});
    expect(v('2027-01-05').credits).toContainEqual({date:'2027-01-05',amount:1000});
});
