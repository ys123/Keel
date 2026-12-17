import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// R63 (B216, B217): Panel subtitles that only explain what a block is or where its data comes from now sit behind the
// (i) next to the title; subtitles with numbers, dates, a state or a next step stay visible.
const root = process.cwd();
const walk = (dir: string): string[] => readdirSync(join(root, dir)).flatMap((f) => {
    const p = join(dir, f);
    return statSync(join(root, p)).isDirectory() ? walk(p) : /\.tsx$/.test(f) ? [p] : [];
});
const sources = [...walk('app'), ...walk('components')].map((p) => ({ p, s: readFileSync(join(root, p), 'utf8') }));

// key → the file whose (i) now holds it
const MOVED: Record<string, string> = {
    policySub: 'components/profile/ProfileSections.tsx',
    brokerConnectionSub: 'components/profile/ProfileSections.tsx',
    dataSourcesSub: 'components/profile/ProfileSections.tsx',
    apiKeysSub: 'components/profile/ProfileSections.tsx',
    signInMethodsSub: 'components/profile/ProfileSections.tsx',
    holdingsSub: 'components/ledger/LedgerDashboard.tsx',
    manualSub: 'components/profile/DataEntryPanels.tsx',
    'audit.sub': 'app/(root)/ledger/page.tsx',
    'audit.stockSub': 'app/(root)/ledger/page.tsx',
    totalReturnSub: 'app/(root)/dashboard/page.tsx',
    symbolsSub: 'app/(root)/watchlist/page.tsx',
    shadowSub: 'app/(root)/performance/page.tsx',
    behaviorSub: 'app/(root)/performance/page.tsx',
    fundingSub: 'app/(root)/performance/page.tsx',
    boundarySub: 'app/(root)/performance/page.tsx',
    stockSub: 'app/(root)/performance/page.tsx',
    cycleSub: 'components/review/CycleReviewPanel.tsx',
    viaSource: 'app/(root)/stocks/[symbol]/page.tsx',
    financialsTableSub: 'app/(root)/stocks/[symbol]/page.tsx',
    viaAlphaVantage: 'app/(root)/stocks/[symbol]/page.tsx',
};
// R68: compareSub went with the compare Panel (WatchWorkspace's compare note says it)
const KEPT = ['passwordSub', 'reconcileSub', 'entriesSub', 'lastImport', 'pendingEventsSub', 'alertsSubPaused', 'yearSub', 'protocolSub', 'decisionSub', 'pendingSub'];
const subUses = (key: string) => sources.filter(({ s }) => new RegExp(`sub=\\{[a-z]+\\('${key.replace('.', '\\.')}'`).test(s)).map(({ p }) => p);
const esc = (k: string) => k.replace('.', '\\.');

describe('R63 moved into (i) (B216)', () => {
    it.each(Object.entries(MOVED))('%s is no longer a subtitle and is in an info', (key, file) => {
        expect(subUses(key)).toEqual([]);
        const s = readFileSync(join(root, file), 'utf8');
        expect(s).toMatch(new RegExp(`info=\\{[^\\n]*[a-z]\\('${esc(key)}'`));
    });
    it('StockOrders and the market page title carry their line in the (i)', () => {
        expect(readFileSync(join(root, 'components/calculator/StockOrders.tsx'), 'utf8')).not.toMatch(/section-sub">\{t\('sub'\)/);
        const market = readFileSync(join(root, 'app/(root)/market/page.tsx'), 'utf8');
        expect(market).not.toMatch(/page-sub">\{t\('sub'\)/);
        expect(market).toMatch(/<InfoTip label=\{t\('title'\)\}[^>]*>\{t\('sub'\)\}<\/InfoTip>/);
    });
});

describe('R63 kept visible (B217)', () => {
    it.each(KEPT)('%s is still a visible subtitle', (key) => {
        expect(subUses(key).length + sources.filter(({ s }) => s.includes(`'${key}'`) && /section-sub|sub=/.test(s)).length).toBeGreaterThan(0);
    });
});
