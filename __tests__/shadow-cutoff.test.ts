import mongoose from 'mongoose';
import {afterAll,afterEach,beforeAll,beforeEach,expect,it,vi} from 'vitest';
import {clearMemoryDb,startMemoryDb,stopMemoryDb} from './helpers/memory-db';
import {getBehaviorReview} from '@/lib/behavior-review';
import {behaviorEventModel} from '@/database/models/behavior-event.model';
import {syncShadow} from '@/lib/shadow/store';
import {ensurePortfolios} from '@/lib/portfolio';
vi.mock('@/database/mongoose',async ()=>(await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('@/lib/better-auth/auth',()=>({requireUserIdForRead:async()=>'local-case',requireUserId:async()=>'local-case'}));
vi.mock('next/cache',()=>({revalidatePath:()=>{}}));
vi.mock('next/headers',()=>({headers:async()=>new Headers()}));
type Bar={date:string,open:number,close:number,low:number,divCash:number,splitFactor:number};
const feed=vi.hoisted(()=>({bars:[] as Bar[]}));
vi.mock('@/lib/market/daily-bars',()=>({getDailyBarsResult:async()=>({bars:feed.bars})}));
vi.mock('@/lib/market/reference',()=>({orderAdjustment:async()=>({day:'2026-12-14',split:1,dividend:1})}));
beforeAll(startMemoryDb,120000);
afterAll(stopMemoryDb);
beforeEach(async()=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-28T18:00:00Z'));await clearMemoryDb();});
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers()});
it('display time zone cannot shift the trial origin',async()=>{
  const userId='local-case';await ensurePortfolios(userId);
  const E=behaviorEventModel(mongoose);
  const t=Date.now(),day=86400000;
  await E.create({userId,type:'page_view',at:new Date(t-2*day),path:'/performance'});
  const a=await getBehaviorReview();
  await E.create({userId,type:'rule_change',at:new Date(t-62*day),data:{setting:'displayTimeZone',value:'Asia/Shanghai'}});
  const b=await getBehaviorReview();
  const extract=(x:typeof a)=>({start:new Date(x.since!).toISOString(),off:x.summary.off});
  expect(extract(b)).toEqual(extract(a));
});
it('same ex-date and same bars, change only the date sync first runs',async()=>{
  const row=async()=>mongoose.connection.db!.collection('shadow_predictions').findOne({buyDate:'2026-12-14'},{projection:{_id:0,buyDate:1,predictedLimit:1,ruleFillPrice:1,shadowFillPrice:1}});
  const day=(n:number,p=100)=>({date:'2026-12-'+n,open:p,close:p,low:p,divCash:0,splitFactor:1});
  const sync=async(d:string)=>{vi.setSystemTime(new Date(d));await syncShadow()};
  const run=async(early:boolean)=>{
    await clearMemoryDb();feed.bars=[day(11)];
    if(early)await sync('2026-12-11T23:00:00Z');
    const prior=await row();
    await sync('2026-12-14T13:00:00Z');
    const preOpen=await row();
    feed.bars.push({...day(14),low:99.75,divCash:1},day(15,95),day(16),day(17),day(18));
    await sync('2026-12-18T23:00:00Z');
    return {prior,preOpen,settled:await row()};
  };
  const early=await run(true),monday=await run(false);
  expect(early.settled).toEqual(monday.settled);
  expect(monday.settled).toMatchObject({predictedLimit:9949,ruleFillPrice:9500,shadowFillPrice:9500});
});

import { executablePair, settlePair } from '@/lib/shadow/executable';
import { getShadowProgress } from '@/lib/shadow/store';
import { recordPageView, setFocusMode, setFocusHidesMarket } from '@/lib/actions/behavior.actions';
import { fillModel } from '@/database/models/ledger.model';

const series = [11,14,15,16,17,18].map(n=>({date:'2026-12-'+n,open:100,close:100,low:97,divCash:0,splitFactor:1}));
it('merged and fallback orders cannot manufacture a ladder advantage',()=>{
    const p=executablePair(15000,10000,'whole',.005,{split:1,dividend:0},new Set())!;
    expect(p.shadow).toHaveLength(1);
    expect(p.shadow[0]).toMatchObject({tif:'Day',order:{n:1,L:10050}});
    const settled=settlePair(series,'2026-12-14',p)!;
    expect(settled.rule).toEqual(settled.shadow);
    expect(settled.edge).toBe(0);
});
it.each(['whole','frac','amt'] as const)('paired capital, fees and terminal wealth for %s',mode=>{
    const p=executablePair(120000,10000,mode,.005,{split:1,dividend:0},new Set())!;
    const q=settlePair(series,'2026-12-14',p)!;
    for(const leg of [q.rule,q.shadow]){
        expect(leg.cash).toBeGreaterThanOrEqual(0);
        expect(leg.value).toBe(leg.cash+Math.round(leg.shares*10000));
    }
    expect(settlePair(series.filter((_,i)=>i!==3),'2026-12-14',p)).toBeNull();
    expect(settlePair(series.map((b,i)=>i===1?{...b,splitFactor:2}:b),'2026-12-14',p)).toBeNull();
});
it('charges the same per-fill fee and values the remaining unfilled order in cash',()=>{
    const p=executablePair(15000,10000,'whole',.005,{split:1,dividend:0},new Set(),25)!;
    const result=settlePair(series,'2026-12-14',p)!;
    expect(result.shadow.fees).toBe(25);
    expect(result.rule.value).toBe(14975);
    const gap=settlePair(series.map(b=>({...b,low:102,open:102})),'2026-12-14',p)!;
    expect(gap.rule).toMatchObject({value:15000,fees:0,unfilled:1});
});
it('a prior preview cannot consume a slot, and retrospective observations cannot trigger a portfolio suggestion',async()=>{
    await ensurePortfolios('local-case');
    feed.bars=series.slice(0,1);
    vi.setSystemTime(new Date('2026-12-11T22:00Z'));
    await syncShadow();
    expect(await mongoose.connection.db!.collection('shadow_predictions').countDocuments({buyDate:'2026-12-14'})).toBe(0);
    vi.setSystemTime(new Date('2026-12-18T22:00Z'));
    feed.bars=series;
    const rows=await getShadowProgress();
    expect(rows.find(r=>r.model==='ideal')).toMatchObject({weeks:1,suggestion:null});
    expect(rows.find(r=>r.model==='account')).toMatchObject({weeks:0,passed:false,suggestion:null});
});
it('stores the effective hiding preference and lists unlinked in-window buys separately',async()=>{
    await ensurePortfolios('local-case');
    await setFocusMode(true);
    await setFocusHidesMarket(true);
    await recordPageView('/performance');
    for(const qty of [3,30]) await fillModel(mongoose).create({userId:'local-case',account:'schwab',effectiveDate:'2026-12-14',postedDate:'2026-12-14',
        qty,symbol:'QQQI',amountCents:-10000*qty,price:100,action:'Buy',source:'schwab_csv',sourceRef:'r'+qty,feesCents:0});
    const r=await getBehaviorReview();
    expect(r.exposure).toEqual({hidden:1,visible:0,unknown:0});
    expect(r.unmatched?.map(x=>x.qty).sort((a,b)=>a-b)).toEqual([3,30]);
});

import { accountTrial } from '@/lib/shadow/account';
import { predictWeek } from '@/lib/shadow/simulate';
import { DEFAULT_SCHEDULE } from '@/lib/plan-dates';
import { saveOrderSettings } from '@/lib/actions/order-settings.actions';
import { importSchwabCsv } from '@/lib/actions/ledger.actions';
vi.mock('@/lib/rate-limit',()=>({isRateLimited:async()=>false}));

it('freezes only one prospective comparison per account and week, with verified funding',async()=>{
    vi.setSystemTime(new Date('2026-12-09T13:00:05Z'));
    await ensurePortfolios('local-case');
    expect(await saveOrderSettings({sym:'QQQI',month:{'2026-12':'750'}})).toEqual({ok:true});
    const csv='Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount\n12/08/2026,MoneyLink Transfer,,Transfer,,,,$750.00';
    expect(await importSchwabCsv('paper.csv',csv,'schwab')).toMatchObject({ok:true,added:1});
    const week=['08','09','10','11'].map(x=>({...series[0],date:'2026-12-'+x}));
    const plan=predictWeek(week.slice(0,1),'2026-12-09')!;
    const sync=(bars:typeof week)=>accountTrial('local-case','ladder','QQQI',DEFAULT_SCHEDULE,bars,{plan,split:1,dividend:0});
    expect((await sync(week.slice(0,1)))?.current?.amount).toBe(15000);
    plan.referenceCents=7000;
    expect((await sync(week.slice(0,1)))?.current?.rule[0].order.L).toBe(10050);
    await ensurePortfolios('other');
    expect((await accountTrial('other','ladder','QQQI',DEFAULT_SCHEDULE,week))?.gate.weeks).toBe(0);
    vi.setSystemTime(new Date('2026-12-11T23:00:05Z'));
    expect((await sync(week))?.gate).toMatchObject({weeks:1,meanEdge:0,passed:false});
    expect(await mongoose.connection.db!.collection('shadow_account_trials').countDocuments()).toBe(1);
});
