import mongoose from 'mongoose';
import {afterAll,afterEach,beforeAll,beforeEach,expect,it,vi} from 'vitest';
import {clearMemoryDb,startMemoryDb,stopMemoryDb} from './helpers/memory-db';
import {ensurePortfolios} from '@/lib/portfolio';
import {getCycleReview,getFillQuality} from '@/lib/review/store';
import {getReviewProtocol} from '@/lib/review/protocol-store';
import {getBehaviorReview} from '@/lib/behavior-review';
import {behaviorEventModel} from '@/database/models/behavior-event.model';
import {fillModel} from '@/database/models/ledger.model';
import {marketDailyBarModel} from '@/database/models/market-daily-bar.model';
import {cycleBounds,cycleTradingDays} from '@/lib/review/cycle';
import {buyDates} from '@/lib/nyse-calendar';
import {DEFAULT_SCHEDULE} from '@/lib/plan-dates';
vi.mock('@/database/mongoose',async ()=>(await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('@/lib/better-auth/auth',()=>({requireUserIdForRead:async()=>'reader',requireUserId:async()=>'reader'}));
vi.mock('next/cache',()=>({revalidatePath:()=>{}}));
vi.mock('next/headers',()=>({headers:async()=>new Headers()}));
vi.mock('@/lib/market/base-rates',()=>({getBaseRates:async()=>null}));
vi.mock('@/lib/secrets/api-keys',()=>({getTiingoCredentials:async()=>({key:null,plan:'starter'})}));
vi.mock('@/lib/order-settings-store',()=>({readOrderSettings:async()=>({sym:'QQQI',month:{'2026-12':'5025'}})}));
beforeAll(startMemoryDb,120000);
afterAll(stopMemoryDb);
beforeEach(()=>{vi.useFakeTimers({toFake:['Date']})});
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers()});
const init=async (date:string)=>{
  vi.setSystemTime(new Date(date+'T17:00:00Z'));
  await clearMemoryDb();await ensurePortfolios('reader');
};
const days=(y:number,m:number)=>cycleTradingDays(cycleBounds(y,m,DEFAULT_SCHEDULE),DEFAULT_SCHEDULE.closed);
const bar=(symbol:string,date:string,p=100,lo=p)=>({symbol,date,open:p,high:p,low:lo,close:p,adjClose:p,source:'tiingo',fetchedAt:new Date()});
const fill=(date:string,symbol:string,q=1,p=100,index=0)=>({userId:'reader',account:'schwab',symbol,postedDate:date,effectiveDate:date,
  action:'Buy',source:'schwab_csv' as const,sourceRef:date+symbol+'-'+index,qty:q,price:p,amountCents:-Math.round(p*q*100),feesCents:0});
const behaviorInput=async()=>{
  await behaviorEventModel(mongoose).create([{userId:'reader',type:'page_view',at:new Date('2026-12-09T14:00:00Z')},
    {userId:'reader',type:'regret_score',ref:'first',score:1,at:new Date('2026-12-09T20:30:00Z')}]);
  return await getBehaviorReview();
};
it('economically identical fills on all fifteen dates',async()=>{
  const test=async(parts:number[])=>{
    await init('2027-03-15');
    const ym=[[2026,12],[2027,1],[2027,2]];
    const dates=ym.flatMap(([y,m])=>buyDates(y,m));
    await marketDailyBarModel(mongoose).insertMany(ym.flatMap(([y,m])=>days(y,m)).map(d=>bar('QQQI',d)));
    const trades=dates.flatMap(d=>parts.map((q,i)=>fill(d,'QQQI',q,100,i)));
    await fillModel(mongoose).insertMany(trades);
    const cycles=await getCycleReview(),behavior=await behaviorInput();
    const q=await getReviewProtocol({cycles,behavior,annual:null});
    const split=q.questions.find(x=>x.id==='splitVsLump')!;
    if(split.id!=='splitVsLump') throw new Error('Missing split vs lump question');
    return {parts,dates:dates.length,cash:trades.reduce((s,r)=>s+r.amountCents,0),A:cycles.rows.map(r=>r.avgA),
      off:cycles.rows.map(r=>r.offPlan),status:q.questions[0].status,split};
  };
  const single=await test([1.13]),two=await test([.56,.57]);
  expect(single.dates).toBe(15);expect(single.cash).toBe(two.cash);
  expect(single.status).toBe(two.status);
  expect(single.split.status).toBe(two.split.status);
  expect([single.split.option,two.split.option]).toEqual([false,false]);
  expect(single.split.sample.n).toBe(two.split.sample.n);
});
it('a different symbol cannot change the same-day replacement',async()=>{
  const test=async(reverse:boolean)=>{
    await init('2027-01-15');
    const bills=[fill('2026-12-21','QQQI',10,110),fill('2026-12-21','BBB',10,90)];
    const trades=[fill('2026-12-09','QQQI'),...(reverse?bills.reverse():bills)];
    const bars=['2026-12-08',...days(2026,12)].flatMap(d=>['QQQI','BBB'].map(s=>d==='2026-12-14'?bar(s,d,103,102):bar(s,d,d==='2026-12-21'?(s==='QQQI'?110:90):100)));
    await marketDailyBarModel(mongoose).insertMany(bars);await fillModel(mongoose).insertMany(trades);
    const q=await getFillQuality(false);
    return {insert:trades.slice(1).map(t=>t.symbol),read:q.rows.map(r=>[r.symbol,r.plan]),target:q.missed.find(m=>m.date==='2026-12-14'),total:q.total};
  };
  const forward=await test(false),reverse=await test(true);
  expect([forward.total.netCents,reverse.total.netCents]).toEqual([-9500,-9500]);
  for (const r of [forward,reverse]) expect(r.target).toMatchObject({symbol:'QQQI',costCents:9500,status:'done'});
});

it.each([10,12])('R03 | month %s does not make three valid funding periods out of three securities',async m=>{
  await init('2027-01-15');
  const symbols=['QQQI','BBB','CCC'];
  const start=cycleBounds(2026,m,DEFAULT_SCHEDULE).d1;
  await marketDailyBarModel(mongoose).insertMany(days(2026,m).flatMap(d=>symbols.map((s,i)=>({...bar(s,d),open:99.89+i/100,low:99}))));
  await fillModel(mongoose).insertMany(symbols.map(s=>fill(start,s)));
  const cycles=await getCycleReview(),behavior=await behaviorInput();
  const q=await getReviewProtocol({cycles,behavior,annual:null});
  const split=q.questions.find(x=>x.id==='splitVsLump')!;
  if(split.id!=='splitVsLump') throw new Error('Missing split vs lump question');
  expect(split.sample.n).toBeLessThanOrEqual(m===10?0:1);
  expect(split.option).toBe(false);
});

import { xirr } from '@/lib/review/xirr';
import { valueAt } from '@/lib/review/annual';
import { closeLookup } from '@/lib/review/store';
import { qualityRows } from '@/lib/review/fill-quality';

it('does not select an arbitrary root between 10 and 20 percent',()=>{
  expect(xirr([-10000,23000,-13200].map((cents,i)=>({date:String(2021+i)+'-01-01',cents})))).toBeNull();
});
it('stale closes and unbooked split quantities cannot value a portfolio',()=>{
  const close=closeLookup({Q:[{date:'2026-12-10',open:50,close:50,splitFactor:2}]});
  const a={date:'2026-12-09',account:'schwab',kind:'fill' as const,qty:2,amountCents:-20000,symbol:'Q'};
  const b={...a,date:'2026-12-10',action:'CA split',amountCents:0};
  expect(valueAt([a],b.date,close)).toBeNull();
  expect(valueAt([a,b],b.date,close)).toBe(0);
  expect(valueAt([a,b],'2026-12-11',close)).toBeNull();
});
it('rounds partial savings once per order',()=>{
  const trade={id:'a',account:'schwab',symbol:'Q',date:'2026-12-10',qty:.5,price:100,brokerOrderId:'q'};
  const quotes={Q:[bar('Q','2026-12-09'),bar('Q',trade.date,100.25)]};
  const rows=qualityRows([trade,{...trade,id:'b'}],quotes,new Map(),()=> 'etf');
  expect(rows.reduce((s,r)=>s+r.savingsCents!,0)).toBe(25);
});

import { readOrderSettings } from '@/lib/order-settings-store';
it('an undated selection cannot backfill an old plan, a dated legacy plan can be estimated', async()=>{
  await init('2027-01-15');
  const first='2026-12-09';
  const settings=await readOrderSettings('reader') as {sym:string;month:Record<string,string>;savedAt?:string};
  const source=await import('@/lib/order-settings-store');
  settings.sym='AAA';
  settings.month={'2026-12':'100.25'};
  vi.spyOn(source,'readOrderSettings').mockResolvedValue(settings as Awaited<ReturnType<typeof readOrderSettings>>);
  await marketDailyBarModel(mongoose).insertMany(['2026-12-08',...days(2026,12)].map(d=>bar('AAA',d,d==='2026-12-08'?100:d==='2026-12-21'?110:103)));
  await fillModel(mongoose).create(fill('2026-12-21','AAA',1,110));
  const noProof=await getFillQuality(false);
  expect(noProof.missed.find(m=>m.date===first)).toMatchObject({symbol:'',status:'unknown',costCents:null});
  expect(noProof.total.counted).toBe(0);
  settings.savedAt='2026-12-08T18:00:00Z';
  const known=await getFillQuality(false);
  expect(known.missed.find(m=>m.date===first)).toMatchObject({symbol:'AAA',basis:'estimated',costCents:975});
  expect(known.total.planned).toBe(1);
});
