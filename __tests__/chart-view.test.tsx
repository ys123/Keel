import { readFileSync } from 'node:fs';
import * as React from 'react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/dynamic', () => ({ default: () => () => <div data-chart-canvas /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));

import WatchWorkspace from '@/components/chart/WatchWorkspace';
import { DEFAULT_LAYOUT } from '@/lib/chart/watch-layout';
import ViewToggle from '@/components/chart/ViewToggle';
import { isInPlan, resolveView } from '@/lib/chart/view';
import { watchSpec, type WatchLabels } from '@/lib/chart/spec';
import { buildSeries, type SeriesBar } from '@/lib/chart/series';
import { DEFAULT_POLICY, effectiveAtFor, equalTargets, type PolicySettings, type PolicyVersion } from '@/lib/policy';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import type { WatchData } from '@/lib/chart/store';

// R29 (B86-B88): a symbol in the plan opens on the decision view, one out of it on the watch view only

const zh = JSON.parse(readFileSync('messages/zh.json', 'utf8'));
const render = (node: React.ReactNode) => renderToString(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{node}</NextIntlClientProvider>);

const version = (n: number, settings: PolicySettings, createdAt: string, effectiveAt: string): PolicyVersion =>
    ({ version: n, settings, reason: 'test', createdAt, effectiveAt });
const withBasket = (symbols: string[]): PolicySettings => ({ ...DEFAULT_POLICY, etfTargets: equalTargets(symbols) });
const view = (inPlan: boolean, q?: string) => resolveView(inPlan, q);

describe('default view (B86)', () => {
    const now = new Date('2026-12-09T15:00:00Z');
    const v1 = version(1, withBasket(['QQQI']), '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');

    it('QQQI in the basket: decision view', () => {
        expect(view(isInPlan({ versions: [v1], now, symbol: 'QQQI', heldQty: 0 }))).toBe('plan');
        // no saved policy yet: the default basket (QQQI) is in force
        expect(view(isInPlan({ versions: [], now, symbol: 'QQQI', heldQty: 0 }))).toBe('plan');
    });
    it('SCHD, not held and not in the policy: watch view, whatever the address asks for', () => {
        const inPlan = isInPlan({ versions: [v1], now, symbol: 'SCHD', heldQty: 0 });
        expect(inPlan).toBe(false);
        expect(view(inPlan)).toBe('watch');
        expect(view(inPlan, 'plan')).toBe('watch');
    });
    it('held but taken out of the basket: decision view', () => {
        const v2 = version(2, withBasket(['JEPQ']), '2026-06-01T00:00:00Z', '2026-06-08T00:00:00Z');
        expect(isInPlan({ versions: [v1, v2], now, symbol: 'QQQI', heldQty: 0 })).toBe(false);
        expect(view(isInPlan({ versions: [v1, v2], now, symbol: 'QQQI', heldQty: 12 }))).toBe('plan');
    });
    it('a stock with a plan in force: decision view', () => {
        const plan = { symbol: 'NVDA', lossBudgetCents: 100_000, totalBuys: 8, startWeek: '2026-11-30' };
        const v2 = version(2, { ...withBasket(['QQQI']), stockPlans: [plan as PolicySettings['stockPlans'][number]] }, '2026-11-01T00:00:00Z', '2026-11-08T00:00:00Z');
        expect(isInPlan({ versions: [v1, v2], now, symbol: 'NVDA', heldQty: 0 })).toBe(true);
    });
    it('in the plan: the watch view on request', () => {
        expect(view(true, 'watch')).toBe('watch');
        expect(view(true, 'plan')).toBe('plan');
        expect(view(true, 'nonsense')).toBe('plan');
    });
});

describe('cooling-off (B87)', () => {
    it('SCHD added to the basket stays on the watch view for 7 days, then the decision view from the day it takes effect', () => {
        const v1 = version(1, withBasket(['QQQI']), '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        const madeAt = new Date('2026-12-01T14:00:00Z');
        const next = withBasket(['QQQI', 'SCHD']);
        const effective = effectiveAtFor([v1], madeAt, next);
        expect(effective.getTime() - madeAt.getTime()).toBe(7 * 24 * 3600_000);
        const v2 = version(2, next, madeAt.toISOString(), effective.toISOString());
        const at = (iso: string) => view(isInPlan({ versions: [v1, v2], now: new Date(iso), symbol: 'SCHD', heldQty: 0 }));
        expect(at('2026-12-01T14:00:01Z')).toBe('watch');
        expect(at('2026-12-05T12:00:00Z')).toBe('watch');
        expect(at('2026-12-08T13:59:59Z')).toBe('watch');
        expect(at('2026-12-08T14:00:00Z')).toBe('plan');
        expect(at('2026-12-20T00:00:00Z')).toBe('plan');
    });
});

function sessions(from: string, n: number): string[] {
    const out: string[] = [];
    for (let d = from; out.length < n; d = addDays(d, 1)) if (isTradingDay(d)) out.push(d);
    return out;
}
const days = sessions('2022-12-01', 1000);
const bars: SeriesBar[] = days.map((d, i) => ({ date: d, open: 80, high: 81, low: 79, close: 80 + Math.cos(i / 30), divCash: i > 0 && days[i - 1].slice(0, 7) !== d.slice(0, 7) && d.slice(5, 7) === '03' ? 0.7 : 0, splitFactor: 1 }));
const data: WatchData = {
    symbol: 'SCHD', isFund: true, points: buildSeries(bars, 0.3), withholding: 0.3, keptCount: 0,
    dividends: bars.filter((b) => b.divCash > 0).map((b) => ({ date: b.date, amount: b.divCash })), splits: [], events: [], earnings: [],
    source: 'tiingo', lastDate: days.at(-1)!, fetchedAt: '2026-12-09T00:00:00Z', stale: false,
};
const labels: WatchLabels = { trPost: '税后', trPre: '税前', price: '价格', dividend: '除息', split: (r) => `拆股 ${r}`, event: (t) => t, earnings: '财报' };

describe('watch view has no order information (B88)', () => {
    it('the watch chart: no buys, cost, limit or normal range in its spec', () => {
        for (const line of ['post', 'pre', 'price'] as const) {
            const spec = watchSpec(data, { range: '5y', interval: 'week', line, candles: false, labels });
            expect(spec.priceLines).toEqual([]);
            expect(spec.band).toBeNull();
            expect(spec.markers.some((m) => m.kind === 'buy')).toBe(false);
            expect(spec.lines).toHaveLength(1);
        }
        const candles = watchSpec(data, { range: '1y', interval: 'day', line: 'price', candles: true, labels });
        expect(candles.lines).toEqual([]);
        expect(candles.candles!.length).toBeGreaterThan(200);
        // candles only for the price
        expect(watchSpec(data, { range: '1y', interval: 'day', line: 'post', candles: true, labels }).candles).toBeNull();
    });
    it('renders no limit, shares or link to this week\'s order', () => {
        const html = render(<WatchWorkspace context="stock" data={data} layout={DEFAULT_LAYOUT} save={async () => ({ ok: true })} />);
        expect(html).toContain('data-chart="watch"');
        for (const word of ['限价', '股数', '本周下单', '/plan', 'data-limit', '成本', '波动带', '阴影']) expect(html).not.toContain(word);
        const toggle = render(<ViewToggle symbol="SCHD" view="watch" inPlan={false} />);
        expect(toggle).toContain('只有看盘视图');
        expect(toggle).not.toContain('?view=plan');
    });
    it('the watch chart and the toggle use no order-card translation keys', () => {
        for (const f of ['components/chart/WatchWorkspace.tsx', 'components/chart/ViewToggle.tsx']) {
            const src = readFileSync(f, 'utf8');
            expect(src).not.toMatch(/useTranslations\('(Calculator|OrderCard|Plan|StockOrder)'\)/);
            expect(src).not.toMatch(/\b(limit|shares|limitAt|avgCost|band)\b['"]/);
            expect(src).not.toMatch(/href=["'`]\/plan/);
        }
    });
    it('the in-plan toggle links both views', () => {
        const html = render(<ViewToggle symbol="QQQI" view="plan" inPlan />);
        expect(html).toContain('?view=watch');
        expect(html).toContain('?view=plan');
    });
});
