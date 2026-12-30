import { updatePortfolio } from '@/lib/actions/portfolio.actions';
// MongoDB 回归。合成账户、时钟与权益价格，实际调用导入、对账、预算和订单保护。
import { afterAll,afterEach,beforeAll,beforeEach,expect,it,vi } from 'vitest';
import { clearMemoryDb,startMemoryDb,stopMemoryDb } from './helpers/memory-db';
import { ensurePortfolios } from '@/lib/portfolio';
import { importSchwabCsv, getLedger, saveStatement } from '@/lib/actions/ledger.actions';
import { getOrderGuide } from '@/lib/actions/order-settings.actions';
import { orderCycle } from '@/lib/boundary';
import { orderBudget } from '@/lib/order-budget';
import { orderFor } from '@/lib/order-calc';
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
const upload=(body:string,acct='schwab',title='')=>importSchwabCsv('sim.csv',title+header+'\n'+body,acct);
const snapshot=(cash:string,date='2026-12-08',positions:{symbol:string;qty:string}[]=[])=>saveStatement({account:'schwab',cash,asOf:date,positions});
const policies=(['off','principal','all'] as const).flatMap(roll=>
  (['cash','dca','drip'] as const).map(mode=>({roll,mode})));
it.each(policies)('C04 | $roll / $mode same zero-net distribution across d1 with current funding',async({roll,mode})=>{
  const replay=async(date:string)=>{
    await clearMemoryDb();await ensurePortfolios('local-case');
    expect(await updatePortfolio('schwab',{name:'ETF',source:'schwab_csv',role:'etf',rolloverMode:roll,reinvestmentMode:mode,cashReserveCents:0})).toMatchObject({ok:true});
    const rows=[
      '11/03/2026,MoneyLink Transfer,,Cash,,,,5200',
      '11/04/2026,Buy,QQQI,ETF,100,50,,-5000',
      '12/09/2026,MoneyLink Transfer,,Cash,,,,1000',
      date+',Reinvest Dividend,QQQI,ETF,,,,100',
      date+',NRA Tax Adj,QQQI,ETF,,,,-30',
      date+',Reinvest Shares,QQQI,ETF,1.4,50,,-70'
    ];
    expect(await upload(rows.join('\n'))).toMatchObject({ok:true,added:6});
    expect(await snapshot('1200',today,[{symbol:'QQQI',qty:'101.4'}])).toMatchObject({ok:true});
    expect((await getLedger('schwab')).reconcile?.ok).toBe(true);
    const g=await getOrderGuide('QQQI');
    expect(g.failed).toBeFalsy();
    const b=orderBudget({cycle:orderCycle(today,new Set(),[],{})!,closed:new Set(),funding:[],choices:{},ledger:g,monthly:()=>100000,override:()=>null,cap:5025,ladder:false,verified:false});
    const o=orderFor(b.amount,5000,'whole',.005);
    return {cash:g.cashCents,opening:g.opening?.principal,carry:b.rollover,credit:b.dividendCredit,drip:b.dividendReserve+b.priorDrip,amount:b.amount,available:b.available,shares:o.ok&&o.mode==='whole'?o.n:0};
  };
  const onTime=await replay('12/09/2026');
  const crossing=await replay('12/09/2026 as of 12/08/2026');
  expect(onTime).toMatchObject({cash:120000,credit:0,drip:0,available:roll==='off'?100000:120000,amount:roll==='off'?20000:24000,shares:roll==='off'?3:4});
  // Compare budget, not historic opening cash measured before the distribution actually posted.
  const base={...onTime};base.opening=undefined;
  const shifted={...crossing};shifted.opening=undefined;
  expect(shifted).toEqual(base);
});
