// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { expect, it, vi } from 'vitest';
import zh from '@/messages/zh.json';
import HoldingGate from '@/components/overview/HoldingGate';
import Holdings from '@/components/overview/Holdings';
import NextStep from '@/components/overview/NextStep';
import { curve } from '@/lib/overview/holding';
import { buildSeries } from '@/lib/chart/series';
import { recordOverviewExpand } from '@/lib/actions/overview.actions';
import { parseWatchSession, watchWeeks } from '@/lib/watch';
import { watchClock } from '@/components/chart/WatchSessionBeacon';
import { countEtf } from '@/lib/overview/orders';
import { DEFAULT_POLICY } from '@/lib/policy';
import { DEFAULT_ORDER_SETTINGS } from '@/lib/order-settings';

vi.mock('@/lib/actions/overview.actions', () => ({ recordOverviewExpand: vi.fn(async () => {}), saveOverviewRange: vi.fn() }));
const wrap = (child: React.ReactNode) => <NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{child}</NextIntlClientProvider>;
const day = '2026-12-14';
const cycle = { key: '2026-12', year: 2026, month: 12, dates: [day], next: day };
const source = readFileSync('app/(root)/dashboard/page.tsx', 'utf8');

it('B311/B320 next step precedes account on mobile and never renders execution details', () => {
    const html = renderToStaticMarkup(wrap(<NextStep status={[]} today={day} cycle={cycle} etf={2} stocks={1} placed filled={false} completed={[]} />));
    expect(html).toContain('今天');
    expect(html).toContain('已下');
    expect(html).not.toMatch(/data-order-|限价|股数|复制|\$\d/);
    expect(source).not.toMatch(/Calculator|data-order-|StockReviewCard/);
    expect(source.indexOf('<NextStep')).toBeLessThan(source.indexOf('<Account'));
    expect(source).toContain('min-[900px]:grid-cols-');
    expect(countEtf(cycle, { ...DEFAULT_ORDER_SETTINGS, manual: { ABC: '47.52' }, over: { [day]: '120.84' } },
        { ...DEFAULT_POLICY, orderType: 'ladder' }, [], {}, 'ABC', null)).toBe(2);
});
it('B312/B315 one single-symbol link per holding, fixed scale and true low even when clipped', () => {
    const series = buildSeries([100, 50, 75].map((close, i) => ({ date: '2026-12-' + (14 + i), open: close, high: close, low: close, close, divCash: 0, splitFactor: 1 })), .3);
    const d = curve(series, day, 'held');
    const cards = ['ABC', 'DEF', 'XYZ'].map(symbol => ({ symbol, fund: true, weight: .33, target: null, series: { held: d, '1y': d, '3y': d } }));
    const html = renderToStaticMarkup(wrap(<Holdings cards={cards} initial="held" />));
    expect(html.match(/data-holding=/g)).toHaveLength(3);
    expect(html.match(/data-floor="-40"/g)).toHaveLength(3);
    expect(html.match(/data-clipped/g)).toHaveLength(3);
    expect(html).toContain('-50.0%');
    expect(html).not.toMatch(/QQQ|benchmark|mode=compare|\/stocks\//);
});
it('B316/B317 explicit expansion is local to this visit and date, focus always wins', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const div = document.createElement('div');
    const root = createRoot(div);
    const show = (today: string, hidden = false) => act(async () => {
        root.render(wrap(<HoldingGate today={today} hidden={hidden} defer><b>chart</b></HoldingGate>));
    });
    try {
        await show(day);
        expect(div.textContent).not.toContain('chart');
        await act(async () => { div.querySelector('button')!.click(); });
        expect(div.textContent).toContain('chart');
        expect(recordOverviewExpand).toHaveBeenCalledOnce();
        await show('2026-12-15');
        expect(div.querySelector('button')).toBeTruthy();
        await show(day, true);
        expect(div.querySelector('button')).toBeNull();
        expect(div.textContent).not.toContain('chart');
    } finally {
        await act(async () => root.unmount());
        vi.unstubAllGlobals();
    }
});
it('B318 the dashboard beacon counts only as overview', () => {
    let now = Date.parse(day);
    const clock = watchClock('/dashboard', () => now, 'overview');
    now += 1000;
    const body = JSON.parse(clock.stop()!);
    expect(parseWatchSession(body, now)).toMatchObject({ path: '/dashboard', seconds: 1, mode: 'overview' });
    expect(parseWatchSession({ ...body, mode: 'grid' }, now)).toBeNull();
    expect(watchWeeks({ now, sessions: [{ at: now, seconds: 120, mode: 'overview' }], offPlanFills: [], policyChanges: [] })[0].byMode.overview).toBe(2);
});
it('B319 the full review is above stock orders only on plan', () => {
    const plan = readFileSync('app/(root)/plan/page.tsx', 'utf8');
    expect(plan.indexOf('<StockReviewCard')).toBeGreaterThan(0);
    expect(plan.indexOf('<StockReviewCard')).toBeLessThan(plan.indexOf('<StockOrders'));
    expect(source).toContain('/plan#review-');
});
