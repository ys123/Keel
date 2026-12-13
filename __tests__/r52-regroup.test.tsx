import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import StatusBar from '@/components/StatusBar';
import { overviewStatus } from '@/lib/overview/status';

// R52: pages regrouped ("result → action → records and settings"), navigation unchanged, no block lost.
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const zh = JSON.parse(read('messages/zh.json'));

describe('navigation unchanged (B178)', () => {
    it('the sidebar has the same entries, in the same order, as before the batch', () => {
        const src = read('components/shell/Sidebar.tsx');
        const hrefs = [...src.matchAll(/\{ href: '([^']+)', icon: \w+, label: '(\w+)' \}/g)].map((m) => `${m[1]}:${m[2]}`);
        expect(hrefs).toEqual(['/dashboard:overview', '/watchlist:watchlist', '/plan:calculator', '/ledger:ledger', '/performance:performance', '/market:market']);
    });
});

// The Panel titles each page renders, before the batch (4a929a6) and now. A merged block names where it went.
const titlesIn = (src: string) => [...src.matchAll(/<Panel\b[^>]*?\btitle=\{[a-zA-Z]+\('([A-Za-z.]+)'/g)].map((m) => m[1]).sort();
const PAGES: { file: string; before: string[]; merged?: Record<string, string> }[] = [
    {
        file: 'app/(root)/dashboard/page.tsx',
        before: ['freshnessTitle', 'nextBuyTitle', 'totalReturnTitle'],
        merged: { freshnessTitle: 'status bar (components/StatusBar.tsx), with the old IBKR reminder' },
    },
    {
        file: 'app/(root)/ledger/page.tsx',
        before: ['audit.stockTitle', 'audit.title', 'entriesTitle', 'holdingsTitle', 'ibkrPullTitle', 'importTitle', 'manualTitle', 'pendingEventsTitle', 'rulesTitle', 'statementTitle'],
    },
    {
        file: 'app/(root)/performance/page.tsx',
        before: ['behaviorTitle', 'boundaryTitle', 'fundingTitle', 'policyTitle', 'shadowTitle', 'stockTitle', 'watchTitle'],
    },
    {
        file: 'app/(root)/watchlist/page.tsx',
        before: ['alertsTitle', 'listsTitle', 'symbolsTitle'],
        merged: { listsTitle: 'the list tabs are the header of the symbols panel' },
    },
    {
        file: 'components/profile/ProfileColumns.tsx',
        // R58 (batch 10): the "details" block is gone; the name is edited in place in the header (ProfileHeader)
        before: ['apiKeysTitle', 'brokerConnectionTitle', 'dataSourcesTitle', 'focusTitle', 'fundingTitle', 'passwordTitle', 'policyTitle', 'secEmailTitle', 'signInMethodsTitle'],
    },
];

describe('no block lost (B179)', () => {
    it.each(PAGES)('$file keeps every Panel, or says where it was merged', ({ file, before, merged = {} }) => {
        const now = new Set(titlesIn(read(file)));
        for (const title of before) expect(now.has(title) || title in merged, `${file}: ${title}`).toBe(true);
        for (const title of Object.keys(merged)) expect(now.has(title), `${title} was merged`).toBe(false);
    });

    it('the stock page keeps dividends, plan, chart and reference panels on both views', () => {
        const src = read('app/(root)/stocks/[symbol]/page.tsx');
        for (const part of ['<MyPlan symbol', '<PriceSection symbol', '<Dividends symbol', '<FundamentalsBand symbol']) expect(src.split(part).length - 1, part).toBe(part === '<MyPlan symbol' ? 2 : 1);
        // decision view: plan before the chart; watch view: plan (folded) after everything
        const plan = src.indexOf("{view === 'plan' && (");
        const chart = src.indexOf('<PriceSection symbol');
        const watchPlan = src.indexOf("{view === 'watch' && (\n");
        expect(plan).toBeGreaterThan(-1);
        expect(plan).toBeLessThan(chart);
        expect(watchPlan).toBeGreaterThan(src.indexOf('<FundamentalsBand symbol'));
        expect(src).toContain('data-reference');
    });

    it('/performance reads: review → behaviour → rule changes → shadow', () => {
        const src = read('app/(root)/performance/page.tsx');
        const at = (s: string) => { const i = src.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i; };
        const order = ['<ProtocolPanel', '<CycleReviewPanel', '<AnnualReviewPanel', "t('boundaryTitle')", "t('behaviorTitle')", "t('watchTitle')", "t('stockTitle')", "t('policyTitle')", "t('fundingTitle')", "t('shadowTitle')"].map(at);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
    });

    it('/ledger: per account holdings → data in → reconcile → entries → audits; manual and pending events last', () => {
        const src = read('app/(root)/ledger/page.tsx');
        const body = src.slice(src.indexOf('<h2 id="ibkr"'));
        const at = (s: string, from = 0) => { const i = body.indexOf(s, from); expect(i, s).toBeGreaterThan(-1); return i; };
        const schwab = at('<h2 id="schwab"');
        expect(at('{holdingsPanel(schwab')).toBeLessThan(at("t('importTitle')"));
        expect(at("t('importTitle')")).toBeLessThan(at("t('rulesTitle')"));
        expect(at("t('rulesTitle')")).toBeLessThan(at("t('statementTitle')"));
        expect(at("t('statementTitle')")).toBeLessThan(at('{reconcilePanel(schwab'));
        expect(at('{reconcilePanel(schwab')).toBeLessThan(at('{recordPanels(schwab'));
        expect(at('{recordPanels(schwab')).toBeLessThan(at("t('manualTitle')"));
        expect(at("t('manualTitle')")).toBeLessThan(at('id="pending-events"'));
        expect(at("t('ibkrPullTitle')")).toBeLessThan(schwab);
    });

    it('Profile: API keys and data sources side by side in the right column', () => {
        const src = read('components/profile/ProfileColumns.tsx');
        const right = src.slice(src.indexOf('id="profile-right"'));
        expect(right.indexOf('id="api-keys"')).toBeLessThan(right.indexOf('id="data-sources"'));
        expect(right.indexOf('id="data-sources"')).toBeLessThan(right.indexOf('id="sec-email"'));
        expect(src.slice(0, src.indexOf('id="profile-right"'))).toContain('id="broker-connection"');
    });
});

describe('Overview status bar (B180)', () => {
    const render = (lines: ReturnType<typeof overviewStatus>) => renderToString(
        <NextIntlClientProvider locale="zh" messages={zh}><StatusBar lines={lines} /></NextIntlClientProvider>,
    );
    const ok = { ibkr: { connected: true, token: { state: 'ok' as const, daysLeft: 300 } }, staleSymbols: [], pendingEvents: 0 };

    it('shows nothing when all three are fine', () => {
        expect(overviewStatus(ok)).toEqual([]);
        expect(render([])).toBe('');
    });

    it('one line each, linking to where it is handled', () => {
        const lines = overviewStatus({ ibkr: { connected: false }, staleSymbols: ['QQQI'], pendingEvents: 2 });
        expect(lines.map((l) => [l.key, l.href])).toEqual([
            ['brokerNotConnected', '/profile#broker-connection'],
            ['stale', '/profile#data-sources'],
            ['events', '/ledger#pending-events'],
        ]);
        const html = render(lines);
        expect(html).toContain('IBKR 没有连接');
        expect(html).toContain('QQQI');
        expect(html).toContain('2 条事件等你确认');
        expect(html.match(/<li>/g)).toHaveLength(3);
    });

    it('an expiring IBKR token is the broker line', () => {
        const [line] = overviewStatus({ ...ok, ibkr: { connected: true, token: { state: 'expiring', daysLeft: 9 } } });
        expect(line).toMatchObject({ key: 'tokenExpiring', days: 9 });
        expect(render([line])).toContain('9 天');
    });

    it('the ledger has the pending-events anchor the status bar links to', () => {
        expect(read('app/(root)/ledger/page.tsx')).toContain('id="pending-events"');
    });
});
