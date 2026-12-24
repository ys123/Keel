import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as React from 'react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    session: { user: { id: 'u1' } } as { user: { id: string } } | null,
    created: [] as unknown[],
    market: { hidden: false, ask: false, recent: [] as string[], compare: [] as string[] },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('next/dynamic', () => ({ default: () => () => <div data-chart-canvas /> }));
vi.mock('@/lib/actions/chart.actions', () => ({ getWatchData: vi.fn(async () => null), getIntraday: vi.fn(async () => null) }));
vi.mock('@/lib/better-auth/auth', () => ({ getAuthoritativeSession: vi.fn(async () => h.session), requireUserIdForRead: vi.fn(async () => h.session?.user.id ?? '') }));
vi.mock('@/lib/chart/store', () => ({ readWatchData: vi.fn(async () => null) }));
vi.mock('@/database/mongoose', () => ({ connectToDatabase: vi.fn(async () => ({})) }));
vi.mock('@/database/models/behavior-event.model', () => ({ behaviorEventModel: () => ({ create: vi.fn(async (doc: unknown) => { h.created.push(doc); }) }) }));
vi.mock('@/lib/rate-limit', () => ({ isRateLimited: vi.fn(async () => false) }));
vi.mock('@/lib/actions/behavior.actions', () => ({ getMarketState: vi.fn(async () => h.market) }));
vi.mock('@/components/FocusNotice', () => ({ default: function FocusNotice() { return <p data-focus-notice />; } }));
vi.mock('next-intl/server', () => ({ getTranslations: vi.fn(async () => (k: string) => k) }));

import WatchWorkspace from '@/components/chart/WatchWorkspace';
import { DEFAULT_LAYOUT } from '@/lib/chart/watch-layout';
import { watchClock } from '@/components/chart/WatchSessionBeacon';
import { POST } from '@/app/api/behavior/watch-session/route';
import MarketPage from '@/app/(root)/market/page';
import FocusNotice from '@/components/FocusNotice';
import { compareSpec, compareWindows } from '@/lib/chart/spec';
import { maxDrawdown, periodStats } from '@/lib/chart/stats';
import { buildSeries, rebase, type SeriesBar } from '@/lib/chart/series';
import { parseWatchSession, recoveryTrigger, shouldAskRecovery, watchWeeks } from '@/lib/watch';
import { defaultCompare } from '@/lib/watch-store';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import type { WatchData } from '@/lib/chart/store';

// R30 (B89-B97): the watch page and the watch chart

const zh = JSON.parse(readFileSync('messages/zh.json', 'utf8'));
const render = (node: React.ReactNode) => renderToString(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{node}</NextIntlClientProvider>);

function sessions(from: string, n: number): string[] {
    const out: string[] = [];
    for (let d = from; out.length < n; d = addDays(d, 1)) if (isTradingDay(d)) out.push(d);
    return out;
}
const days = sessions('2021-01-04', 1500);
const monthly = (i: number) => i > 0 && days[i - 1].slice(0, 7) !== days[i].slice(0, 7);
// QQQI-like: lower price growth, a large monthly distribution; QQQ-like: more growth, a small quarterly one
const qqqiBars: SeriesBar[] = days.map((d, i) => ({ date: d, open: 50, high: 51, low: 49, close: 50 + 3 * Math.sin(i / 40), divCash: monthly(i) ? 0.6 : 0, splitFactor: 1 }));
const qqqBars: SeriesBar[] = days.slice(200).map((d, i) => ({ date: d, open: 300, high: 301, low: 299, close: 300 * (1 + i / 1500) + 10 * Math.sin(i / 25), divCash: monthly(i + 200) && ['03', '06', '09', '12'].includes(d.slice(5, 7)) ? 0.5 : 0, splitFactor: 1 }));
const watch = (symbol: string, bars: SeriesBar[]): WatchData => ({
    symbol, isFund: true, points: buildSeries(bars, 0.3), withholding: 0.3, keptCount: 0,
    dividends: bars.filter((b) => b.divCash > 0).map((b) => ({ date: b.date, amount: b.divCash })), splits: [], events: [], earnings: [],
    source: 'tiingo', lastDate: bars.at(-1)!.date, fetchedAt: '2026-12-09T00:00:00Z', stale: false,
});
const QQQI = watch('QQQI', qqqiBars);
const QQQ = watch('QQQ', qqqBars);

describe('compare (B89)', () => {
    for (const range of ['1y', '5y', 'all'] as const) {
        it(`${range}: both lines start at 0% on the same day, and the table's return is the R27 series'`, () => {
            const spec = compareSpec([QQQI, QQQ], { range, interval: 'day' });
            expect(spec.percent).toBe(true);
            expect(spec.lines.map((l) => l.label)).toEqual(['QQQI', 'QQQ']);
            expect(spec.lines.map((l) => l.data[0].value)).toEqual([0, 0]);
            expect(spec.lines[0].data[0].time).toBe(spec.lines[1].data[0].time);
            for (const [i, d] of [QQQI, QQQ].entries()) {
                const from = spec.lines[i].data[0].time;
                const win = rebase(d.points, from);
                const stats = periodStats(d.symbol, compareWindows([QQQI, QQQ], range)[i].window, d.dividends, 0.3)!;
                expect(stats.totalReturn).toBeCloseTo(win.at(-1)!.trPost / win[0].trPost - 1, 12);
                expect(spec.lines[i].data.at(-1)!.value).toBeCloseTo(stats.totalReturn * 100, 9);
            }
        });
    }
    it('weekly lines still start at 0%; four symbols at most', () => {
        const spec = compareSpec([QQQI, QQQ], { range: '5y', interval: 'week' });
        expect(spec.lines.every((l) => l.data[0].value === 0)).toBe(true);
        expect(compareSpec([QQQI, QQQ, { ...QQQ, symbol: 'A' }, { ...QQQ, symbol: 'B' }, { ...QQQ, symbol: 'C' }], { range: '1y', interval: 'day' }).lines).toHaveLength(4);
    });
    it('/market compares QQQI and QQQ, then the other basket ETFs, four at most', () => {
        expect(defaultCompare(['QQQI'])).toEqual(['QQQI', 'QQQ']);
        expect(defaultCompare(['JEPQ', 'QQQI', 'SCHD', 'DIVO'])).toEqual(['QQQI', 'QQQ', 'JEPQ', 'SCHD']);
    });
});

describe('max drawdown (B90)', () => {
    it('value, start and end dates of the deepest fall', () => {
        const v = [100, 120, 90, 110, 60, 130, 100].map((value, i) => ({ date: `2026-01-0${i + 1}`, value }));
        expect(maxDrawdown(v)).toEqual({ value: 60 / 120 - 1, peak: '2026-01-02', trough: '2026-01-05' });
        expect(maxDrawdown([1, 2, 3].map((value, i) => ({ date: `d${i}`, value })))).toBeNull();
    });
    it('the stats use the after-tax line; annualized only over a year; a trailing 12-month distribution rate', () => {
        const win = compareWindows([QQQI], '5y')[0].window;
        const s = periodStats('QQQI', win, QQQI.dividends, 0.3)!;
        expect(s.maxDrawdown!.value).toBeLessThan(0);
        expect(s.annualized).not.toBeNull();
        // 12 monthly payments of 0.6, 30% withheld, over the last price
        expect(s.distYield).toBeCloseTo((12 * 0.6 * 0.7) / win.at(-1)!.price, 2);
        expect(periodStats('QQQI', compareWindows([QQQI], '1m')[0].window, QQQI.dividends, 0.3)!.annualized).toBeNull();
    });
    it('a split inside the 12 months restates the earlier payments in today\'s shares', () => {
        const win = compareWindows([QQQI], '5y')[0].window;
        const last = win.at(-1)!.date;
        const mid = addDays(last, -180);
        const plain = periodStats('QQQI', win, QQQI.dividends, 0.3)!.distYield!;
        const split = periodStats('QQQI', win, QQQI.dividends, 0.3, [{ date: mid, ratio: 2 }])!.distYield!;
        const before = QQQI.dividends.filter((d) => d.date > addDays(last, -365) && d.date <= mid).length;
        const after = QQQI.dividends.filter((d) => d.date > mid && d.date <= last).length;
        expect(split / plain).toBeCloseTo((before / 2 + after) / (before + after), 6);
    });
});

describe('the watch chart (B91, B94)', () => {
    it('has the 1-day button on either Tiingo plan (the user\'s rule: Starter may use Tiingo too) and the period table', () => {
        const html = render(<WatchWorkspace context="market" data={QQQI} peers={[QQQ]} layout={DEFAULT_LAYOUT} save={async () => ({ ok: true })} />);
        expect(html).toContain('>1 天<');
        expect(html).toContain('data-stats');
        expect(html).toContain('data-compare');
        expect(html).toContain('起点归一到 0%');
    });
    it('no limit, shares, order card or order link on /market or the watch view', () => {
        const html = render(<WatchWorkspace context="market" data={QQQI} peers={[QQQ]} layout={DEFAULT_LAYOUT} save={async () => ({ ok: true })} />);
        for (const word of ['限价', '股数', '本周下单', '/plan', '下单卡']) expect(html).not.toContain(word);
        const files = ['components/chart/WatchWorkspace.tsx', 'components/chart/IntradayChart.tsx', 'components/market/MarketSearch.tsx', 'components/market/RecoveryPrompt.tsx', 'app/(root)/market/page.tsx'];
        for (const f of files) {
            const src = readFileSync(f, 'utf8');
            expect(src, f).not.toMatch(/Calculator|getStockLimit|readCardLimits|href=["'`]\/plan/);
        }
        // the market page's own text has no order words either
        expect(JSON.stringify(zh.Market)).not.toMatch(/限价|股数|本周下单/);
    });
});

describe('no alerts or notifications for watching (B95)', () => {
    it('the watch code adds no alert, Notification, email or cron', () => {
        const files = execSync("git ls-files lib/watch.ts lib/watch-store.ts lib/chart components/chart components/market 'app/(root)/market' app/api/behavior").toString().trim().split('\n');
        expect(files.length).toBeGreaterThan(8);
        for (const f of files) {
            const src = readFileSync(f, 'utf8');
            expect(src, f).not.toMatch(/\bNotification\b|nodemailer|sendEmail|\bcron\b|\binngest\b|createAlert|AlertModal|serviceWorker|PushManager/);
        }
    });
});

describe('watch_session (B96)', () => {
    beforeEach(() => { h.created = []; h.session = { user: { id: 'u1' } }; });
    it('30 seconds on the page, then to the background: one row of 25-35 seconds', async () => {
        let now = Date.now() - 30_000;
        const clock = watchClock('/market', () => now);
        now += 30_000;
        const body = clock.stop()!;
        expect(clock.stop()).toBeNull(); // the next visibilitychange doesn't send it twice
        const res = await POST(new Request('http://x/api/behavior/watch-session', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } }) as never);
        expect(res.status).toBe(204);
        expect(h.created).toHaveLength(1);
        const row = h.created[0] as { type: string; path: string; data: { seconds: number } };
        expect(row.type).toBe('watch_session');
        expect(row.path).toBe('/market');
        expect(row.data.seconds).toBeGreaterThanOrEqual(25);
        expect(row.data.seconds).toBeLessThanOrEqual(35);
    });
    it('coming back starts a new stretch; junk and strangers are refused', async () => {
        let now = 0;
        const clock = watchClock('/stocks/SCHD', () => now);
        now = 10_000; clock.stop();
        now = 50_000; clock.start();
        now = 62_000;
        expect(JSON.parse(clock.stop()!).seconds).toBe(12);
        const t = Date.now();
        expect(parseWatchSession({ path: '/plan', startedAt: t - 5000, seconds: 5 }, t)).toBeNull();
        expect(parseWatchSession({ path: '/market', startedAt: t + 3_600_000, seconds: 5 }, t)).toBeNull();
        expect(parseWatchSession({ path: '/market', startedAt: t - 5000, seconds: 0 }, t)).toBeNull();
        expect(parseWatchSession({ path: '/stocks/SCHD', startedAt: t - 5000, seconds: 5 }, t)).not.toBeNull();
        // A cross-site form can't send JSON: a text body is refused before it is read
        const form = JSON.stringify({ path: '/market', startedAt: t - 5000, seconds: 5 });
        expect((await POST(new Request('http://x', { method: 'POST', body: form, headers: { 'Content-Type': 'text/plain' } }) as never)).status).toBe(415);
        h.session = null;
        expect((await POST(new Request('http://x', { method: 'POST', body: '{}' }) as never)).status).toBe(401);
    });
    it('the review page counts sessions and minutes per week beside off-plan fills and policy changes', () => {
        const now = Date.parse('2026-12-09T12:00:00Z'); // Wednesday
        const weeks = watchWeeks({
            sessions: [{ at: Date.parse('2026-12-08T15:00:00Z'), seconds: 600 }, { at: Date.parse('2026-12-09T09:00:00Z'), seconds: 300 }, { at: Date.parse('2026-12-02T15:00:00Z'), seconds: 120 }],
            offPlanFills: [Date.parse('2026-12-08T21:00:00Z')], policyChanges: [Date.parse('2026-12-03T10:00:00Z')], now, weeks: 2,
        });
        expect(weeks).toEqual([
            { start: '2026-12-07', sessions: 2, minutes: 15, offPlanFills: 1, policyChanges: 0, byMode: { single: 0, compare: 15, grid: 0, gallery: 0, overview: 0 } },
            { start: '2026-11-30', sessions: 1, minutes: 2, offPlanFills: 0, policyChanges: 1, byMode: { single: 0, compare: 2, grid: 0, gallery: 0, overview: 0 } },
        ]);
    });
});

describe('the recovery prompt (B97)', () => {
    const watchEnd = Date.parse('2026-12-01T15:00:00Z');
    const sessionsList = [{ at: watchEnd - 600_000, seconds: 600 }];
    const now = Date.parse('2026-12-09T15:00:00Z');
    it('a policy change within 24 hours after watching fires once; later than 24 hours does not', () => {
        const change = watchEnd + 5 * 3600_000;
        const trigger = recoveryTrigger({ sessions: sessionsList, offPlanFills: [], policyChanges: [change], now });
        expect(trigger).toBe(change);
        expect(shouldAskRecovery(trigger, null, false)).toBe(true);
        expect(shouldAskRecovery(trigger, now, false)).toBe(false);          // asked already: once
        expect(shouldAskRecovery(trigger, change - 1, false)).toBe(true);    // asked before this trigger
        expect(shouldAskRecovery(trigger, null, true)).toBe(false);          // already hidden
        expect(recoveryTrigger({ sessions: sessionsList, offPlanFills: [], policyChanges: [watchEnd + 25 * 3600_000], now })).toBeNull();
        expect(recoveryTrigger({ sessions: [], offPlanFills: [], policyChanges: [change], now })).toBeNull();
    });
    it('an off-plan fill in the last four weeks fires; an older one does not', () => {
        expect(recoveryTrigger({ sessions: [], offPlanFills: [now - 3 * 86_400_000], policyChanges: [], now })).toBe(now - 3 * 86_400_000);
        expect(recoveryTrigger({ sessions: [], offPlanFills: [now - 30 * 86_400_000], policyChanges: [], now })).toBeNull();
    });
    it('after "yes", /market under focus mode shows the focus notice and no chart', async () => {
        h.market = { hidden: true, ask: false, recent: [], compare: [] };
        const page = await MarketPage();
        const children = React.Children.toArray((page as React.ReactElement<{ children: React.ReactNode }>).props.children) as React.ReactElement[];
        expect(children.some((c) => c.type === FocusNotice)).toBe(true);
        expect(JSON.stringify(children.map((c) => typeof c.type === 'function' ? c.type.name : c.type))).not.toMatch(/WatchWorkspace|WatchSessionBeacon/);
        h.market = { hidden: false, ask: true, recent: ['SCHD'], compare: [] };
        const open = await MarketPage();
        const html = render(open);
        expect(html).toContain('data-recovery-prompt');
        // R80 (B306): the recently viewed row moved into the search box's dropdown
        expect(html).not.toContain('data-recent');
        expect(html).toContain('data-market-search');
    });
});
