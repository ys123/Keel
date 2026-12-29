// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import zh from '@/messages/zh.json';
import en from '@/messages/en.json';
import EntryList from '@/components/ledger/EntryList';
import NextStep from '@/components/overview/NextStep';
import Holdings from '@/components/overview/Holdings';
import { brokerImportHref } from '@/lib/profile-tabs';
import { chartPrice } from '@/lib/chart/display-value';
import { reconciliationCheck } from '@/lib/ledger/reconcile-history';
import { buildSeries } from '@/lib/chart/series';
import { watchSpec, compareWindows } from '@/lib/chart/spec';
import { curve, watchHref } from '@/lib/overview/holding';
import { layoutFromQuery } from '@/lib/chart/watch-url';
import { DEFAULT_LAYOUT } from '@/lib/chart/watch-layout';
import type { LedgerEntry } from '@/lib/actions/ledger.actions';

const { remove, refresh } = vi.hoisted(() => ({ remove: vi.fn(), refresh: vi.fn() }));
vi.mock('@/lib/actions/ledger.actions', () => ({ deleteManualEntry: remove }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/lib/actions/overview.actions', () => ({ saveOverviewRange: vi.fn() }));
const wrap = (node: React.ReactNode, locale: 'en' | 'zh' = 'zh') => <NextIntlClientProvider locale={locale} messages={locale === 'zh' ? zh : en} timeZone="UTC">{node}</NextIntlClientProvider>;
const row: LedgerEntry = { id: '123', kind: 'cash_flow', type: 'deposit', postedDate: '2026-12-21', effectiveDate: '2026-12-21', symbol: '', amountCents: 12345, action: 'Deposit', description: '', sourceRef: 'manual-1', source: 'manual' };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    remove.mockReset(); refresh.mockReset();
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const click = (e: Element | null) => act(() => (e as HTMLElement).click());

it('manual delete: opening and cancelling do not mutate; confirm acts once; errors retain record', async () => {
    await act(() => root.render(wrap(<EntryList entries={[row]} portfolioName="Synthetic account" />)));
    await click(host.querySelector('button'));
    expect(remove).not.toHaveBeenCalled();
    const dialog = () => document.body.querySelector('[role="dialog"]');
    expect(dialog()?.textContent).toContain('Synthetic account');
    expect(dialog()?.textContent).toContain('2026-12-21');
    expect(dialog()?.textContent).toContain('123.45');
    const button = (name: string) => [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent === name)!;
    await click(button('取消'));
    expect(remove).not.toHaveBeenCalled();
    await click(host.querySelector('button'));
    remove.mockResolvedValueOnce({ ok: false, error: 'notFound' });
    await click(button('确认删除'));
    expect(refresh).not.toHaveBeenCalled();
    expect(host.textContent).toContain('123.45');
    remove.mockResolvedValueOnce({ ok: true });
    await click(button('确认删除'));
    expect(remove).toHaveBeenLastCalledWith('cash_flow', '123');
    expect(refresh).toHaveBeenCalledTimes(1);
});

it('never treats an import-only or mismatched reconciliation as confirmed', () => {
    expect(reconciliationCheck(null, true)).toBe('notReconciled');
    expect(reconciliationCheck({ok: false}, false)).toBe('reconcileBad');
    expect(reconciliationCheck({ok: true}, false)).toBe('notReconciled');
    expect(reconciliationCheck({ok: true}, true)).toBe('reconciled');
});

it('actual buy records and a next plan remain distinct even with zero available orders', () => {
    const html = renderToStaticMarkup(wrap(<NextStep cycle={{key:'2026-12',year:2026,month:12,dates:['2026-12-28'],next:'2026-12-28'}} today="2026-12-22" status={[]} etf={0} stocks={0} filled placed={false} completed={[]} recorded={2} symbols={['VOO']} needsReview planKnown={false}/>));
    expect(html).toContain('已入账买入 2 笔');
    expect(html).toContain('下次计划');
    expect(html).not.toContain('已成交');
    expect(html).toContain('/ledger#records');
});

it('whole holdings and basket weights are independent, and missing values have no bar', () => {
    const series = { held: null, '1y': null, '3y': null };
    const html = renderToStaticMarkup(wrap(<Holdings initial="held" cards={[{symbol:'VOO',fund:true,weight:.33,basketWeight:1,target:1,series},{symbol:'XYZ',fund:false,weight:.67,target:null,series}]} />));
    expect(html).toContain('33.0%'); expect(html).toContain('100.0%'); expect(html).toContain('不在定投篮子内');
    expect(html).toContain('width:100.0%');
    const missing = renderToStaticMarkup(wrap(<Holdings initial="held" cards={[{symbol:'VOO',fund:true,weight:null,basketWeight:null,target:1,series}]} />));
    expect(missing).not.toContain('width:');
});

it('held and three-year links select the real period; the return matches the same series', () => {
    const points = buildSeries([['2022-01-03',80],['2025-01-02',100],['2026-12-21',120]].map(([date, close]) => ({date:String(date),open:Number(close),high:Number(close),low:Number(close),close:Number(close),divCash:0,splitFactor:1})), .3);
    const data = {points,firstBuy:'2025-01-02',dividends:[],splits:[],events:[],earnings:[]};
    const labels = {trPost:'post',trPre:'pre',price:'price',dividend:'div',split:()=>'',event:()=>'',earnings:'earn'};
    const spec = watchSpec(data,{range:'held',interval:'day',line:'post',candles:false,labels});
    expect(spec.lines[0].data[0].time).toBe(data.firstBuy);
    expect(spec.lines[0].data.at(-1)!.value/spec.lines[0].data[0].value-1).toBeCloseTo(curve(points,data.firstBuy,'held')!.gain);
    const window = compareWindows([{symbol:'VOO',points}], 'held', data.firstBuy)[0].window;
    expect(window[0].date).toBe(data.firstBuy);
    for (const period of ['held','3y'] as const) {
        const q = Object.fromEntries(new URL(watchHref('VOO',period), 'http://localhost').searchParams);
        expect(layoutFromQuery(DEFAULT_LAYOUT,q).layout.range).toBe(period);
    }
});

it.each([999.99,1000.01,1000.49])('quote precision preserves cents at %s', n => expect(chartPrice(n)).toBe(n.toFixed(2)));

it('directs pre-check actions to the right broker and encodes account IDs', () => {
    expect(brokerImportHref('test', 'ibkr_flex')).toBe('/profile?tab=broker#ibkr');
    expect(brokerImportHref('test', 'schwab_csv')).toBe('/profile?tab=broker#data-in-test');
    expect(brokerImportHref('acct_2', 'manual')).toBe('/profile?tab=entry&portfolio=acct_2#manual-entry');
    expect(brokerImportHref('a#b', 'manual')).toBe('/profile?tab=broker#data-in-a%23b');
    expect(brokerImportHref()).toBe('/profile?tab=broker');
});
