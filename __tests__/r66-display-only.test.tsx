// R66 (B237–B240): pages other than Profile only show and record; every setting is changed in Profile.
import { describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// ---- B240: the import scan ---------------------------------------------------------------------------------------

/** Server actions that change a setting (README §14 R66). Names as they are in the code. */
const SETTING_WRITERS = [
    'proposePolicy', // investment policy: basket, order type, shares, cooling-off, single-stock limit
    'setFundingDay', 'setWithholdingRate', 'saveMarketClosures',
    'proposeStockPlan', 'saveReasonCard',
    'saveApiKey', 'deleteApiKey', 'testApiKey', 'setTiingoPlan',
    'saveIbkrConnection', 'deleteIbkrConnection', 'testIbkrConnection',
    'setFocusMode', 'setFocusHidesMarket', 'setSecContactEmail', 'setDisplayTimeZone',
    'updateProfile', 'changePassword',
    'createPortfolio', 'updatePortfolio', 'archivePortfolio', 'deletePortfolio', // R60: Portfolios are managed in Profile only
];
/** Allowed outside Profile, with why. */
const ALLOWED: Record<string, string> = {
    // The language switcher in the sidebar: a display preference kept in a cookie, not a rule for any calculation
    'components/LanguageSwitcher.tsx': 'setLocale',
};

function resolve(from: string, spec: string): string | null {
    let base: string;
    if (spec.startsWith('@/')) base = join(root, spec.slice(2));
    else if (spec.startsWith('.')) base = join(dirname(join(root, from)), spec);
    else return null;
    for (const ext of ['', '.tsx', '.ts', '/index.tsx', '/index.ts']) {
        const p = base + ext;
        if (existsSync(p) && statSync(p).isFile()) return relative(root, p);
    }
    return null;
}

const files = (dir: string): string[] => readdirSync(join(root, dir)).flatMap((n) => {
    const p = join(dir, n);
    return statSync(join(root, p)).isDirectory() ? files(p) : [p];
});

/** Every page, layout and component reachable from app/(root) outside profile/, and what each imports from lib/actions. */
function reachable(): Map<string, string[]> {
    const entries = files('app/(root)').filter((f) => !f.startsWith('app/(root)/profile/') && /\.(tsx|ts)$/.test(f));
    const seen = new Map<string, string[]>();
    const queue = [...entries];
    while (queue.length) {
        const f = queue.pop()!;
        if (seen.has(f)) continue;
        const src = read(f);
        const actions: string[] = [];
        for (const m of src.matchAll(/import\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g)) {
            const [, typeOnly, what, spec] = m;
            if (spec.startsWith('@/lib/actions/')) {
                if (!typeOnly) actions.push(...(what.match(/\{([\s\S]*)\}/)?.[1] ?? '').split(',').map((x) => x.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]).filter((x) => x && !/^type\s/.test(x)));
                continue;
            }
            // Follow pages' own components only: components/ and app/
            const next = resolve(f, spec);
            if (next && (next.startsWith('components/') || next.startsWith('app/')) && !next.startsWith('app/(root)/profile/')) queue.push(next);
        }
        seen.set(f, actions);
    }
    return seen;
}

describe('pages only show and record (R66)', () => {
    it('B240: no page outside Profile imports an action that changes a setting', () => {
        const graph = reachable();
        expect(graph.size).toBeGreaterThan(40);
        const bad: string[] = [];
        for (const [file, names] of graph) {
            for (const n of names) if (SETTING_WRITERS.includes(n) && ALLOWED[file] !== n) bad.push(`${file}: ${n}`);
        }
        expect(bad).toEqual([]);
        // The order card and the stock page are reached (the scan would miss nothing by not reaching them)
        expect(graph.has('components/calculator/Calculator.tsx')).toBe(true);
        expect(graph.has('components/stocks/StockPlanPanel.tsx')).toBe(true);
        expect(graph.has('components/profile/StockPlansCard.tsx')).toBe(false);
    });

    it('the writers still exist under these names (a rename would empty the scan)', () => {
        const all = files('lib/actions').map(read).join('\n');
        for (const n of SETTING_WRITERS) expect(all).toMatch(new RegExp(`export async function ${n}\\b`));
    });
});

// ---- B237: the order card shows the rules, read-only -----------------------------------------------------------

describe('order card rules line (B237)', () => {
    it('has no order type / shares / closed-day inputs and links to Profile', () => {
        const src = read('components/calculator/Calculator.tsx');
        expect(src).not.toMatch(/update\(\{\s*(plan|mode|closed)\s*:/);
        expect(src).not.toMatch(/type="date"/);
        expect(src).toContain('data-testid="rules-line"');
        expect(src).toContain('href="/profile?tab=plan#policy"');
        // order type and shares come from the policy in force (or DEFAULT_POLICY), never order_settings
        expect(src).toContain('const planType = inForce.orderType;');
        expect(src).toContain('const shareMode = inForce.shares;');
        const zh = JSON.parse(read('messages/zh.json')).Calculator;
        expect(zh.rulesLine).toContain('{symbols} · {orderType} · {shares}');
        expect(zh.orderType).toBeUndefined();
        expect(zh.extraClosures).toBeUndefined();
    });

    it('the card\'s save no longer writes closed days, order type or shares (Profile owns them)', async () => {
        const src = read('lib/actions/order-settings.actions.ts');
        const save = src.slice(src.indexOf('export async function saveOrderSettings'), src.indexOf('export type OrderGuide'));
        expect(save).not.toMatch(/\$set:\s*\{\s*settings\s*\}/);
        expect(save).toMatch(/\$setOnInsert: \{ 'settings\.closed': closed \}/);
        expect(save).not.toMatch(/'settings\.(plan|mode|closed)':\s*(plan|mode|closed)\s*,\s*'settings/);
    });
});

// ---- B238: closed days from Profile are what every buy date reads ----------------------------------------------

const h = vi.hoisted(() => ({ doc: null as null | { settings: Record<string, unknown> }, calls: [] as unknown[] }));
vi.mock('@/database/mongoose', () => ({ connectToDatabase: async () => ({}) }));
vi.mock('@/database/models/order-settings.model', () => ({
    orderSettingsModel: () => ({
        updateOne: async (_q: unknown, update: { $set?: Record<string, unknown>; $setOnInsert?: Record<string, unknown> }) => {
            h.calls.push(update);
            const isNew = !h.doc;
            h.doc ??= { settings: {} };
            const apply = (o?: Record<string, unknown>) => { for (const [k, v] of Object.entries(o ?? {})) h.doc!.settings[k.replace('settings.', '')] = v; };
            apply(update.$set);
            if (isNew) apply(update.$setOnInsert);
            return { matchedCount: isNew ? 0 : 1, upsertedCount: isNew ? 1 : 0 };
        },
        findOne: () => ({ lean: async () => h.doc }),
    }),
}));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'u1', requireUserIdForRead: async () => 'u1' }));
vi.mock('@/lib/rate-limit', () => ({ isRateLimited: async () => false }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/funding', () => ({ readFundingSchedule: async () => [] }));

describe('extra closed days live in Profile (B238)', () => {
    it('Profile saves them; the order card\'s later save keeps them; readPlanSchedule reads them', async () => {
        const { saveMarketClosures, getMarketClosures } = await import('@/lib/actions/market-closures.actions');
        const { saveOrderSettings } = await import('@/lib/actions/order-settings.actions');
        const { readPlanSchedule } = await import('@/lib/plan-schedule');
        h.doc = null;
        await saveOrderSettings({ month: { '2026-12': '1000' }, closed: [] });
        const r = await saveMarketClosures(['2026-12-24', 'nope', '2026-12-24']);
        expect(r).toEqual({ ok: true, closed: ['2026-12-24'] });
        // An order card open since before the change saves its old (empty) copy: the closed day stays
        await saveOrderSettings({ month: { '2026-12': '1200' }, closed: [], plan: 'ladder' });
        expect(await getMarketClosures()).toEqual(['2026-12-24']);
        const schedule = await readPlanSchedule('u1');
        expect([...schedule.closed]).toEqual(['2026-12-24']);
        expect(h.doc!.settings.month).toEqual({ '2026-12': '1200' });
        expect(h.doc!.settings.plan).toBeUndefined();
    });
});

// ---- B239: the stock plan moved to Profile; the stock page shows the same plan read-only -----------------------

describe('stock plans (B239)', () => {
    it('Profile holds the forms (proposeStockPlan, saveReasonCard); the stock page only links there', () => {
        const forms = read('components/profile/StockPlanForms.tsx');
        expect(forms).toContain('proposeStockPlan(panel.symbol');
        expect(forms).toContain('saveReasonCard(panel.symbol');
        const page = read('components/stocks/StockPlanPanel.tsx');
        expect(page).not.toMatch(/<form|<input|<textarea/);
        expect(page).toContain('/profile?tab=plan&stock=');
        expect(page).toContain('#stock-plans');
        expect(read('components/profile/ProfileSections.tsx')).toContain('id="stock-plans"');
        expect(read('components/profile/ProfileSections.tsx')).toContain('id="market-closures"');
    });

    it('the read-only summary shows the plan in force, buys made and the reason card version', async () => {
        const { renderToString } = await import('react-dom/server');
        const { NextIntlClientProvider } = await import('next-intl');
        const { default: StockPlanPanel } = await import('@/components/stocks/StockPlanPanel');
        const messages = JSON.parse(read('messages/zh.json'));
        const html = renderToString(
            <NextIntlClientProvider locale="zh" messages={messages} timeZone="Asia/Singapore">
                <StockPlanPanel panel={{
                    symbol: 'NVDA', isFund: false, reference: null, upcoming: [],
                    plan: { symbol: 'NVDA', lossBudgetCents: 100_000, totalBuys: 8, startWeek: '2026-12-07' },
                    pending: [{ version: 4, effectiveAt: '2026-12-20T00:00:00Z', plan: { symbol: 'NVDA', lossBudgetCents: 150_000, totalBuys: 8, startWeek: '2026-12-07' } }],
                    reason: null,
                    reasons: [{ version: 2, why: '数据中心业务', invalidators: ['a', 'b', 'c'], checklist: [], createdAt: '2026-12-01T00:00:00Z' }],
                    status: { kind: 'order', buyDate: '2026-12-14', index: 3, count: 8, amountCents: 25_000, capCents: 200_000, investedCents: 50_000 },
                }} />
            </NextIntlClientProvider>,
        ).replace(/<!-- -->/g, '');
        expect(html).toContain('生效中：亏损预算 $1,000，上限 $2,000（成本），共 8 笔，从 2026-12-07 这周开始');
        expect(html).toContain('已买 2/8 笔。');
        expect(html).toContain('v4 冷静期中');
        expect(html).toContain('理由卡 · v2');
        expect(html).toContain('href="/profile?tab=plan&amp;stock=NVDA#stock-plans"');
        expect(html).not.toContain('<input');
    });
});
