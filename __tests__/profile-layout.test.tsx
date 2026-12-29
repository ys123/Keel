import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { chromium, type Browser } from 'playwright';
import { profileData } from './fixtures/profile-data';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/profile' }));

// R16 (B27, B28, B42): Profile sections, rendered from the real components with a full set of data and laid out
// in Chromium with the app's own Tailwind CSS and shell (248px sidebar, padded workspace).
let browser: Browser;
let page: string;

beforeAll(async () => {
    const { PlanTab, PortfolioTab, BrokerTab, EntryTab, DataTab, PrefsTab, SecurityTab } = await import('@/components/profile/ProfileSections');
    const messages = JSON.parse(readFileSync(join(process.cwd(), 'messages/zh.json'), 'utf8'));
    const body = renderToString(
        <NextIntlClientProvider locale="zh" messages={messages} timeZone="Asia/Singapore">
            {/* R59: every tab's content, one after another, each as wide as the real tab panel */}
            <PlanTab data={profileData} />
            <PortfolioTab data={{ portfolios: [{
                id: 'sample', name: '示例组合', source: 'schwab_csv', role: 'etf', order: 0, currency: 'USD', archivedAt: null,
                records: 3, accountValueCents: 604305, cashCents: 79717, totalReturnCents: 4305,
                statementCashCents: null, reconciled: null, connected: false,
                holdings: [{ symbol: 'QQQI', qty: 78.25, avgCost: 67.62, firstBuy: '2026-10-12', marketValueCents: 524588 }],
            }] }} />
            <BrokerTab data={{ ...profileData, entry: [{ id: 'flex', name: '自动同步', source: 'ibkr_flex', role: 'stock', lastImport: null, rules: [], syncTarget: true }, { id: 'sample', name: '示例组合', source: 'schwab_csv', role: 'etf', lastImport: null, rules: [] }] }} />
            <EntryTab data={{ portfolios: [{ id: 'sample', name: '示例组合', role: 'etf', source: 'schwab_csv', symbols: ['VOO'], reconcile: null }] }} />
            <DataTab data={profileData} />
            <PrefsTab data={profileData} />
            <SecurityTab data={profileData} />
        </NextIntlClientProvider>,
    );
    const from = join(process.cwd(), 'app/globals.css');
    const css = (await postcss([tailwind({ base: process.cwd() })]).process(readFileSync(from, 'utf8'), { from })).css;
    const profileCss = readFileSync(join(process.cwd(), 'app/(root)/profile/profile.css'), 'utf8');
    page = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><style>${css}\n${profileCss}</style></head><body>
<div class="shell"><div class="min-h-0 max-lg:fixed max-lg:-translate-x-full"><aside class="sidebar"></aside></div>
<div class="shell-container"><div class="app"><main class="workspace"><div class="workspace-inner"><div class="profile-page">
<section class="hatch"><div class="card flex items-center gap-4 p-5"><h1 class="text-[22px] font-bold">Rupert</h1></div></section>
${body}</div></div></main></div></div></div></body></html>`;
    browser = await chromium.launch();
}, 60_000);

afterAll(async () => { await browser?.close(); });

async function measure(width: number) {
    const p = await browser.newPage({ viewport: { width, height: 900 } });
    await p.setContent(page);
    const m = await p.evaluate(() => {
        const box = (id: string) => document.getElementById(id)!.getBoundingClientRect();
        const L = box('api-keys');
        const R = box('data-sources');
        const holdings = document.querySelector('#portfolio table')!.parentElement!;
        const scroller = document.querySelector('.workspace') as HTMLElement;
        return {
            left: { top: L.top, bottom: L.bottom, x: L.left },
            right: { top: R.top, bottom: R.bottom, x: R.left },
            holdingsOverflow: holdings.scrollWidth - holdings.clientWidth,
            scrollWidth: Math.max(document.documentElement.scrollWidth, scroller.scrollWidth),
            clientWidth: Math.min(document.documentElement.clientWidth, scroller.clientWidth),
            openDetails: [...document.querySelectorAll('details')].filter((d) => d.open).length,
            // R62: the stored-bars table, problems first
            firstRows: [...document.querySelectorAll('[data-testid="stored-symbols"] tbody [data-symbol]')].slice(0, 6).map((e) => e.getAttribute('data-symbol')),
        };
    });
    const shots = process.env.PROFILE_SHOTS;
    if (shots) {
        mkdirSync(shots, { recursive: true });
        // let the page grow so the full-page shot holds every section
        await p.addStyleTag({ content: '.shell{height:auto;overflow:visible}.shell-container,.app,.workspace{height:auto;overflow:visible}' });
        await p.screenshot({ path: join(shots, `profile-${width}.png`), fullPage: true });
        writeFileSync(join(shots, `profile-${width}.json`), JSON.stringify(m, null, 1));
    }
    await p.close();
    return m;
}

describe('Profile tab layout (R16, R59)', () => {
    // B27 (column heights within 400px) was voided by README §14 (batch 10): Profile is horizontal tabs (R59), one
    // column each; the data tab too since 2026-12-13 (user: API keys above data sources, not side by side).
    it('at 1440px the data tab has API keys above data sources, both full width', async () => {
        const m = await measure(1440);
        expect(m.right.x).toBe(m.left.x);
        expect(m.right.top).toBeGreaterThanOrEqual(m.left.bottom);
    }, 30_000);

    it('at 375px one column without sideways scroll (B28)', async () => {
        const m = await measure(375);
        expect(m.right.top).toBeGreaterThanOrEqual(m.left.bottom);
        expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
        expect(m.holdingsOverflow).toBe(0);
    }, 30_000);

    it('opens with the IBKR setup folded; problem symbols lead the stored-bars table (B42, B235)', async () => {
        const m = await measure(1440);
        expect(m.openDetails).toBe(0);
        expect(m.firstRows).toEqual(['IEF', 'QQQ', 'SCHD', 'TLT', 'VGT', 'VOO']);
    }, 30_000);
});
