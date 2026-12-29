// MongoDB 回归。合成账户、时钟与权益价格，实际调用导入、对账、预算和订单保护。
import { afterAll,afterEach,beforeAll,beforeEach,expect,it,vi } from 'vitest';
import { clearMemoryDb,startMemoryDb,stopMemoryDb } from './helpers/memory-db';
import { ensurePortfolios } from '@/lib/portfolio';
import { getLedger, importSchwabCsv, saveStatement } from '@/lib/actions/ledger.actions';
import { getOrderGuide } from '@/lib/actions/order-settings.actions';
import { orderCycle } from '@/lib/boundary';
import { orderBudget } from '@/lib/order-budget';
import { capOf,orderFor } from '@/lib/order-calc';
import { cardGate } from '@/lib/order-guard';
vi.mock('@/database/mongoose',async ()=>(await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/cache',()=>({revalidatePath:()=>{}}));
vi.mock('next/headers',()=>({headers:async()=>new Headers()}));
vi.mock('@/lib/better-auth/auth',()=>({requireUserId:async()=>'local-case',requireUserIdForRead:async()=>'local-case'}));
vi.mock('@/lib/ledger/prices',()=>({getLedgerPrices:async(symbols:string[])=>({prices:Object.fromEntries(symbols.map(s=>[s,50]))})}));
vi.mock('@/lib/rate-limit',()=>({isRateLimited:async()=>false}));
vi.mock('@/lib/market/base-rates',()=>({getBaseRates:async()=>null}));
const header='Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount';
const today='2026-12-09';
const jump=(d:string)=>vi.setSystemTime(new Date(d+'T14:00:00Z'));
beforeAll(startMemoryDb,120000);
afterAll(stopMemoryDb);
beforeEach(async()=>{vi.useFakeTimers({toFake:['Date']});jump(today);await clearMemoryDb();await ensurePortfolios('local-case');});
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});
const deposit=(when='12/08/2026')=>when+',MoneyLink Transfer,,Transfer,,,,$1000.00';
const upload=(body:string,acct='schwab',title='')=>importSchwabCsv('sim.csv',title+header+'\n'+body,acct);
const snapshot=(cash:string,date='2026-12-08',positions:{symbol:string;qty:string}[]=[])=>saveStatement({account:'schwab',cash,asOf:date,positions});
async function run() {
  const v=await getLedger('schwab'),g=await getOrderGuide('QQQI');
  const cycle=orderCycle(today,new Set(),[],{})!;
  const b=orderBudget({cycle,closed:new Set(),funding:[],choices:{},ledger:g,monthly:()=>100000,override:()=>null,cap:capOf(5000,.005),ladder:false,verified:false});
  const o=orderFor(b.amount,5000,'whole',.005);
  const gate=cardGate({importState:g.importState,cashCents:g.cashCents,reservedCents:o.ok?o.reserved:0});
  return {cash:v.holdings.cashCents,ok:v.reconcile?.ok??null,diff:v.reconcile?.cash.diff??null,
    conflict:!!g.reconciliationConflict,failed:!!g.failed,age:g.importState.days,state:g.importState.state,
    buyingPower:g.cashCents,budget:b.amount,shares:o.ok&&o.mode==='whole'&&!gate?o.n:0};
}

import { markOrderPlaced } from '@/lib/actions/order-settings.actions';

const fillLine=(amount:string)=>'12/08/2026,Buy,QQQI,ETF,19,50,0,-'+amount;
async function seed() {
  expect(await upload(deposit('12/07/2026'))).toMatchObject({ok:true,added:1});
  expect(await snapshot('1000','2026-12-07')).toMatchObject({ok:true});
}
it('C01 | a correct debit alone preserves cash and position',async()=>{
  await seed();
  expect(await upload(fillLine('950.00'))).toMatchObject({ok:true,added:1});
  const a=await run();
  expect(a).toMatchObject({cash:5000,budget:1000,shares:0});
  expect((await getLedger('schwab')).holdings.positions.QQQI).toBe(19);
});
it('C02 | an old matching statement cannot clear a newer unexplained debit or authorize marking an order',async()=>{
  await seed();
  await upload(fillLine('95.00'));
  const a=await run();
  await snapshot('1000','2026-12-07');
  const b=await run();
  const mark=await markOrderPlaced(today,'QQQI');
  expect.soft(a.shares).toBe(0);expect.soft(b.shares).toBe(0);
  expect.soft(a.budget).toBe(0);expect.soft(b.budget).toBe(0);
  expect(mark.ok).toBe(false);
});
it('C03 | corrected export cannot silently accumulate two versions of one fill',async()=>{
  await seed();
  await upload(fillLine('95.00'));
  await upload(fillLine('950.00'));
  const book=(await getLedger('schwab')).holdings;
  const state=await run();
  await upload(fillLine('950.00'));
  const bookAgain=(await getLedger('schwab')).holdings;
  // Either one corrected fill or an unresolved conflict with the order path blocked.
  expect(bookAgain).toEqual(book);
  expect(book.positions.QQQI??0).toBeLessThanOrEqual(19);
  if(!state.failed) expect(book).toEqual({cashCents:5000,positions:{QQQI:19}});
});

import mongoose from 'mongoose';
import { ledgerImportModel } from '@/database/models/ledger.model';
import { confirmImportReview } from '@/lib/actions/ledger.actions';
it('E01 | a corrected record, a matching current statement and explicit review can recover a held import',async()=>{
  await seed();
  const rejected=await upload(fillLine('95.00'));
  expect(rejected.ok).toBe(false);
  const query={userId:'local-case',account:'schwab',state:'failed'} as const;
  const hold=await ledgerImportModel(mongoose).findOne(query).lean();
  expect(hold).toBeTruthy();
  const id=String(hold!._id);
  expect((await run()).failed).toBe(true);
  const old=await confirmImportReview('schwab',id);
  expect(old).toBe(false);
  expect(await upload(fillLine('950.00'))).toMatchObject({ok:true,added:1});
  const corrected=await run();
  expect(corrected).toMatchObject({cash:5000,failed:true});
  expect(await snapshot('51',today,[{symbol:'QQQI',qty:'19'}])).toMatchObject({ok:true});
  const mismatch=await confirmImportReview('schwab',id);
  expect(mismatch).toBe(false);
  vi.setSystemTime(new Date(today+'T14:01:00Z'));
  expect(await snapshot('50',today,[{symbol:'QQQI',qty:'19'}])).toMatchObject({ok:true});
  const matching=await run();
  expect(matching.failed).toBe(true);
  const reviewed=await confirmImportReview('schwab',id);
  const result=await run();
  const second=await confirmImportReview('schwab',id);
  expect(reviewed).toBe(true);
  expect(result).toMatchObject({cash:5000,failed:false,budget:1000,shares:0});
  expect((await getLedger('schwab')).holdings.positions.QQQI).toBe(19);
  expect(second).toBe(false);
});

import { fillModel } from '@/database/models/ledger.model';
import { reviewSchwabTrades } from '@/lib/actions/ledger.actions';

it('quarantines older conflicting CSV fills, requires a current scoped review and retains the original evidence', async () => {
    await seed();
    const prior = await fillModel(mongoose).create({
        userId: 'local-case', account: 'schwab', source: 'schwab_csv', sourceRef: 'schwab:' + 'a'.repeat(32) + '#1',
        symbol: 'QQQI', action: 'Buy', effectiveDate: '2026-12-08', postedDate: '2026-12-08',
        qty: 19, price: 50, feesCents: 0, amountCents: -9500,
    });
    expect((await run()).failed).toBe(true);
    expect(await upload(fillLine('950.00'))).toMatchObject({ok:true, added:1});
    const first = await getLedger('schwab');
    expect(first.incompleteImport).toBe(true);
    expect(first.holdings).toEqual({cashCents:5000,positions:{QQQI:19}});
    const review = first.tradeReview!;
    const choices = [{ id: String(prior._id), replacement: review.rows[0].candidates[0].id }];
    expect(await reviewSchwabTrades('schwab', review.version, choices)).toBe(false);
    await snapshot('50',today,[{symbol:'QQQI',qty:'19'}]);
    expect(await reviewSchwabTrades('schwab', review.version, choices)).toBe(false);
    const current = (await getLedger('schwab')).tradeReview!;
    expect(await reviewSchwabTrades('ibkr', current.version, choices)).toBe(false);
    expect(await reviewSchwabTrades('schwab', current.version, [{id: choices[0].id, replacement:'retain'}])).toBe(false);
    expect(await reviewSchwabTrades('schwab', current.version, choices)).toBe(true);
    expect(await reviewSchwabTrades('schwab', current.version, choices)).toBe(false);
    expect(await upload(fillLine('950.00'))).toMatchObject({ok:true, added:0});
    expect(await run()).toMatchObject({cash:5000,failed:false,budget:1000,shares:0});
    expect((await getLedger('schwab')).holdings.positions.QQQI).toBe(19);
    expect(await fillModel(mongoose).findById(prior._id).lean()).toMatchObject({
        amountCents: -9500, reviewedTrade: { status:'superseded', replacement:choices[0].replacement },
    });
});
