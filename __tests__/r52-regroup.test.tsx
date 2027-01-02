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
        merged: { nextBuyTitle: 'Next step card', totalReturnTitle: 'Account card', freshnessTitle: 'status bar (components/StatusBar.tsx), with the old IBKR reminder' },
    },
    {
        file: 'app/(root)/ledger/page.tsx',
        before: ['audit.stockTitle', 'audit.title', 'entriesTitle', 'holdingsTitle', 'ibkrPullTitle', 'importTitle', 'manualTitle', 'pendingEventsTitle', 'rulesTitle', 'statementTitle'],
        // backlog 2026-12-16: data comes in on Profile → Brokers & records; the ledger only shows
        merged: {
            ibkrPullTitle: 'Profile broker tab (IbkrConnectionForm: pull now + XML upload)',
            importTitle: 'Profile broker tab (components/profile/BrokerConnectionCard.tsx)',
            rulesTitle: 'Profile broker tab (components/profile/BrokerConnectionCard.tsx)',
            statementTitle: 'Profile entry tab (components/profile/DataEntryPanels.tsx)',
            manualTitle: 'Profile entry tab (components/profile/DataEntryPanels.tsx)',
            entriesTitle: 'components/ledger/LedgerRecords.tsx under the records tab, scoped to the active selection',
            holdingsTitle: 'the dashboard (components/ledger/LedgerDashboard.tsx), a row of pictures per holding; the table is folded under details',
        },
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
        file: 'components/profile/ProfileSections.tsx',
        merged: { apiKeysTitle: 'Provider settings in data sources', brokerConnectionTitle: 'Provider panels in BrokerConnectionCard', fundingTitle: 'Settings under investment policy' },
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

    it('/performance reads: summary → cycles → annual results → protocol → activity, rule changes and shadow', () => {
        const src = read('app/(root)/performance/page.tsx');
        const at = (s: string) => { const i = src.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i; };
        const order = ['<ReviewOverview', '<Receipts', '<CycleReviewPanel', '<AnnualReviewPanel', '<ProtocolPanel', '<TabContent name="history"', "t('boundaryTitle')", "t('behaviorTitle')", "t('watchTitle')", "t('stockTitle')", "t('policyTitle')", "t('fundingTitle')", "t('shadowTitle')"].map(at);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
    });

    it('/ledger: retains portfolio comparison, pending events, per-portfolio status, reconciliation, holdings and audits across the five tabs', () => {
        const src = read('app/(root)/ledger/page.tsx');
        const at = (s: string, from = 0) => { const i = src.indexOf(s, from); expect(i, s).toBeGreaterThan(-1); return i; };
        const sec = at('<h2 id={`portfolio-${v.account}`}');
        expect(sec).toBeLessThan(at('{dataStatus(inputs[i])}', sec));
        expect(at('{dataStatus(inputs[i])}', sec)).toBeLessThan(at('{reconcilePanel(v', sec));
        expect(at('{reconcilePanel(v', sec)).toBeLessThan(at('{holdingsPanel(v)}', sec));
        expect(at('{holdingsPanel(v)}', sec)).toBeLessThan(at('{recordPanels(audits[i]', sec));
        expect(at('<PortfolioBar')).toBeLessThan(at('<LedgerDashboard'));
        expect(at('<LedgerDashboard')).toBeLessThan(at('data-testid="account-cards"'));
        expect(at('<TabContent name="records">')).toBeLessThan(at('<LedgerRecords'));
        expect(at('<LedgerRecords')).toBeLessThan(at('id="pending-events"'));
        expect(at('id="pending-events"')).toBeLessThan(at('{sections}'));
        const dashboard = read('components/ledger/LedgerDashboard.tsx');
        for (const tab of ['assets', 'positions', 'flow', 'reconcile']) expect(dashboard).toContain(`<TabContent name="${tab}">`);
    });

    it('/ledger only shows: no import, broker-number or hand-entry form; Profile has them (backlog 2026-12-16)', () => {
        const ledger = read('app/(root)/ledger/page.tsx');
        for (const form of ['LedgerImport', 'StatementForm', 'ManualEntryForm', 'IbkrSyncControls']) expect(ledger, form).not.toContain(form);
        const entry = read('components/profile/DataEntryPanels.tsx');
        const broker = read('components/profile/BrokerConnectionCard.tsx');
        expect(broker).toContain('<LedgerImport portfolioId={row.id}');
        expect(broker).toContain("tl('rulesTitle')");
        expect(broker).not.toMatch(/ManualEntryForm|StatementForm/);
        expect(entry).toContain('id="manual-entry"');
        expect(entry).toContain('<ManualEntryForm');
        expect(entry).toContain('<StatementForm');
        expect(entry).not.toContain('<LedgerImport');
        expect(read('components/ibkr/IbkrConnectionForm.tsx')).toContain('<IbkrSyncControls status={status} upload account={portfolio?.id} />');
    });

    it('Profile: API keys above data sources in the data tab (R59; stacked since 2026-12-13, user decision)', () => {
        const src = read('components/profile/ProfileSections.tsx');
        const data = src.slice(src.indexOf('export function DataTab'), src.indexOf('export function PrefsTab'));
        expect(data.indexOf('id="api-keys"')).toBeGreaterThan(-1);
        expect(data.indexOf('id="api-keys"')).toBeLessThan(data.indexOf('id="data-sources"'));
        expect(data).not.toContain('grid-cols-2');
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
        const lines = overviewStatus({ ibkr: { connected: false }, ibkrNeeded: true, staleSymbols: ['QQQI'], pendingEvents: 2 });
        // G5 priority: events waiting on the user outrank connection and market-data lines
        expect(lines.map((l) => [l.key, l.href])).toEqual([
            ['events', '/ledger#pending-events'],
            ['brokerNotConnected', '/profile?tab=broker#broker-connection'],
            ['stale', '/profile?tab=data&bars=problems#daily-bars'],
        ]);
        const html = render(lines);
        expect(html).toContain('IBKR 没有连接');
        expect(html).toContain('QQQI');
        expect(html).toContain('2 条事件等你确认');
        expect(html.match(/<li>/g)).toHaveLength(3);
    });

    it('an expiring IBKR token is the broker line', () => {
        const [line] = overviewStatus({ ...ok, ibkrNeeded: true, ibkr: { connected: true, token: { state: 'expiring', daysLeft: 9 } } });
        expect(line).toMatchObject({ key: 'tokenExpiring', days: 9 });
        expect(render([line])).toContain('9 天');
    });

    it('the ledger has the pending-events anchor the status bar links to', () => {
        expect(read('app/(root)/ledger/page.tsx')).toContain('id="pending-events"');
    });
});
