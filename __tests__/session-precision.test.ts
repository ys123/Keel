import { it, expect, vi } from 'vitest';
import { orderFor } from '@/lib/order-calc';
import { referenceFromBars } from '@/lib/market/reference';
import { dayResult } from '@/lib/review/markup-window-check.mjs';
vi.mock('@/lib/market/daily-bars',()=>({}));
vi.mock('@/lib/market/tiingo',()=>({}));
const p=(date:string,n:number)=>({date,open:n,high:n,close:n,low:n,divCash:0,splitFactor:1});
const date='2026-12-14';
it('P01 | round half cents once after the ex-date adjustment',()=>{
  const ref=referenceFromBars('QQQI',[p('2026-12-11',49.01)],{lastDate:'2026-12-11',expected:'2026-12-11',behind:0,stale:false},new Date('2026-12-14T13:00Z'),{day:date,split:1,dividend:.505})!;
  expect(ref.closeCents).toBe(4851);
  expect(orderFor(4874,ref.closeCents,'frac',ref.markup)).toMatchObject({ok:false,cap:4875});
});
it('P02 | do not round a low down to a limit before comparing',()=>{
  const bars=[p('2026-12-11',100),{...p(date,101),low:100.501}];
  expect(dayResult(bars,1,60)).toMatchObject({L:10050,filled:false});
  expect(dayResult([bars[0],{...bars[1],low:100.50}],1,60)).toMatchObject({L:10050,filled:true});
});
it('P03 | subtract a known ex-date distribution before sizing the window test limit',()=>{
  const bars=[p('2026-12-11',100),{...p(date,100),divCash:1,low:99.75}];
  expect(dayResult(bars,1,60)).toMatchObject({P:9900,L:9949,filled:false});
});

import { compareQuote } from '@/lib/order-live';
import { sessionCents } from '@/lib/order-calc';

it('keeps raw quotes above the cap and rounds only the final adjusted reference', () => {
    expect(compareQuote(50.4011, 5040)?.kind).toBe('above');
    expect(compareQuote(50.40, 5040)?.kind).toBe('fills');
    expect(sessionCents(98.02, 2, .505)).toBe(4851);
    expect(sessionCents(1e20)).toBe(0);
    for (let i = 1; i <= 4221; i++) {
        expect(sessionCents((5000 + i) / 100, 1, .505)).toBe(4950 + i);
    }
});
