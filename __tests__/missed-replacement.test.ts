import { it, expect } from 'vitest';
import { orderFor, monthlyPlan } from '@/lib/order-calc';
import { missedBuys } from '@/lib/review/fill-quality';
const p=(date:string,n:number)=>({date,open:n,high:n,close:n,low:n,divCash:0,splitFactor:1});
const date='2026-12-14';
const plan={dates:[date],weekEnd:()=> '2026-12-18',barsBySymbol:{AAA:[p('2026-12-11',100),p(date,103)],BBB:[p('2026-12-11',100),p(date,102)]},plannedSymbol:()=> 'AAA',plannedAmount:()=>100500};
const buy=(symbol:string,d:string,price:number)=>({id:symbol+d,account:'schwab',date:d,symbol,qty:10,price});
it('Q01 | another symbol after the week cannot settle the plan',()=>{
  const x=missedBuys({...plan,fills:[buy('BBB','2026-12-21',90)]});
  expect(x[0]).toMatchObject({symbol:'AAA',status:'pending',costCents:null});
});
it('Q02 | another symbol inside the week cannot fill the plan',()=>{
  const x=missedBuys({...plan,fills:[buy('BBB',date,90),buy('AAA','2026-12-21',110)]});
  expect(x[0]).toMatchObject({symbol:'AAA',status:'done',costCents:9500});
});
it('Q03 | actual whole-share tightening prevails over the initial cap',()=>{
  const days=['2026-12-09','2026-12-14','2026-12-21','2026-12-28','2027-01-04'];
  const order=orderFor(10025,10000,'whole',.005);
  expect(order).toMatchObject({mode:'whole',ok:true,n:1,L:10025});
  const x=missedBuys({...plan,dates:[days[0]],weekEnd:()=> '2026-12-11',plannedAmount:(d,L)=>monthlyPlan(10025,days,L)[d]?.amount??0,
    barsBySymbol:{AAA:[p('2026-12-08',100),p(days[0],103)]},fills:[buy('AAA','2026-12-21',110)]});
  expect(x[0]).toMatchObject({symbol:'AAA',plannedShares:1,limit:10025,status:'done',costCents:975});
});

it('conflicting prices without time stay unknown, and the first execution wins when timed',()=>{
    const a = buy('AAA','2026-12-21',110), b = {...a,id:'another',price:95};
    for (const fills of [[a,b],[b,a]]) expect(missedBuys({...plan,fills})[0].status).toBe('unknown');
    expect(missedBuys({...plan,fills:[{...b,executionTime:'202612211020'},{...a,executionTime:'202612210930'}]})[0].costCents).toBe(9500);
    expect(missedBuys({...plan,fills:[a],account:'ibkr'})[0].status).toBe('pending');
});
