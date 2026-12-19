// R67: batch ten checks in a real browser, with demo data and no outside service (same setup as e2e-screens.ts).
//   npm run build && npx tsx scripts/e2e-batch10.ts [outDir]
// - B212: clicking a named watchlist list highlights it at once and the table says aria-busy (server answers slowed)
// - B222: old /profile#anchor links open the right tab and scroll to the block
// - B248: /ledger?account=<id> shows only that Portfolio; its card shows the same cash as its section
// - screenshots at 390 and 1280: the six Profile tabs, the ledger cards (all and one), the watchlist switch
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { MongoClient } from 'mongodb';
import { chromium, type Page } from 'playwright';
import { DEMO_USER, seedDemo } from './seed-demo';
import { PROFILE_TABS } from '../lib/profile-tabs';

const PORT = Number(process.env.E2E_PORT || 3124);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.argv[2] || 'screens/batch10';
const WIDTHS = [390, 1280] as const;
const UNSET = ['FINNHUB_API_KEY', 'FINNHUB_API_KEYS', 'NEXT_PUBLIC_FINNHUB_API_KEY', 'TIINGO_API_KEY', 'ALPHA_VANTAGE_API_KEY', 'NODEMAILER_EMAIL', 'NODEMAILER_PASSWORD', 'GOOGLE_CLIENT_ID', 'GITHUB_CLIENT_ID', 'CRON_SECRET', 'OWNER_EMAIL'];
const OLD_ANCHORS: [string, string][] = [['api-keys', 'data'], ['focus-mode', 'prefs'], ['policy', 'plan'], ['withholding', 'plan'], ['broker-connection', 'broker'], ['data-sources', 'data']];

async function waitForServer(url: string, timeoutMs = 60_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
        try { if ((await fetch(url, { redirect: 'manual' })).status < 500) return; } catch { /* not up */ }
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('next start did not answer in time');
}
const inView = (page: Page, id: string) => page.evaluate((x) => {
    const el = document.getElementById(x);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.top < window.innerHeight && r.bottom > 0;
}, id);

async function main() {
    mkdirSync(OUT, { recursive: true });
    const mongo = await MongoMemoryServer.create();
    const uri = mongo.getUri('openstock-demo');
    const client = await new MongoClient(uri).connect();
    const { userId } = await seedDemo(client.db());
    // a named list to switch to (B212)
    await client.db().collection('watchlistlists').insertOne({
        userId, name: '分红', symbols: [{ symbol: 'SCHD', company: 'Schwab US Dividend Equity ETF', addedAt: new Date() }, { symbol: 'QQQI', company: 'NEOS Nasdaq-100 High Income ETF', addedAt: new Date() }], createdAt: new Date(),
    });
    await client.close();

    const env: NodeJS.ProcessEnv = { ...process.env, MONGODB_URI: uri, BETTER_AUTH_SECRET: 'e2e-screens-secret-0123456789abcdef0123', BETTER_AUTH_URL: BASE, PORT: String(PORT), NODE_ENV: 'production' };
    for (const k of UNSET) delete env[k];
    const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next');
    const server = spawn(process.execPath, [nextBin, 'start', '-p', String(PORT), '-H', '127.0.0.1'], { env, stdio: 'ignore', detached: true });
    const problems: string[] = [];
    const browser = await chromium.launch();
    try {
        await waitForServer(`${BASE}/sign-in`);
        for (const width of WIDTHS) {
            const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, locale: 'zh-CN', timezoneId: 'Asia/Singapore', deviceScaleFactor: 2 });
            let slow = false;
            await context.route(() => true, async (route) => {
                const req = route.request();
                if (new URL(req.url()).origin !== BASE) return route.fulfill({ status: 204, body: '' });
                if (slow && req.headers()['rsc']) await new Promise((r) => setTimeout(r, 800));
                return route.continue();
            });
            const page = await context.newPage();
            const errors: string[] = [];
            page.on('pageerror', (e) => errors.push(String(e)));
            page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
            const signIn = await page.request.post(`${BASE}/api/auth/sign-in/email`, { data: { email: DEMO_USER.email, password: DEMO_USER.password }, headers: { origin: BASE } });
            if (!signIn.ok()) throw new Error(`sign-in failed: ${signIn.status()}`);
            const shot = async (name: string) => { await page.screenshot({ path: `${OUT}/${name}-${width}.png`, fullPage: true }); console.log(`[batch10] ${OUT}/${name}-${width}.png`); };

            // The six Profile tabs
            for (const tab of PROFILE_TABS) {
                await page.goto(`${BASE}/profile?tab=${tab}`, { waitUntil: 'networkidle' });
                const sel = await page.locator('[role="tab"][aria-selected="true"]').getAttribute('href');
                if (!sel?.includes(`tab=${tab}`)) problems.push(`profile ${tab}@${width}: selected tab is ${sel}`);
                await shot(`profile-${tab}`);
            }

            // B222: old anchors
            for (const [id, tab] of OLD_ANCHORS) {
                await page.goto(`${BASE}/profile#${id}`, { waitUntil: 'networkidle' });
                await page.waitForURL((u) => (u.searchParams.get('tab') ?? 'plan') === tab, { timeout: 15_000 }).catch(() => {});
                await page.waitForTimeout(300);
                const now = new URL(page.url());
                if ((now.searchParams.get('tab') ?? 'plan') !== tab) problems.push(`B222 #${id}@${width}: tab=${now.searchParams.get('tab')}, want ${tab}`);
                else if (!(await inView(page, id))) problems.push(`B222 #${id}@${width}: #${id} not scrolled into view`);
            }

            // B248: the ledger cards
            await page.goto(`${BASE}/ledger`, { waitUntil: 'networkidle' });
            const cards = await page.locator('[data-account-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-account-card')));
            if (cards[0] !== 'all' || cards.length < 3) problems.push(`B248@${width}: cards ${cards.join(',')}`);
            await shot('ledger-all');
            const one = cards[cards.length - 1]!; // the last Portfolio (in the demo, the ETF one with records)
            await page.goto(`${BASE}/ledger?account=${one}`, { waitUntil: 'networkidle' });
            const sections = await page.locator('[data-portfolio]:visible').evaluateAll((els) => els.map((e) => e.getAttribute('data-portfolio')));
            if (sections.join() !== one) problems.push(`B248@${width}: ?account=${one} shows sections ${sections.join(',')}`);
            if ((await page.locator(`[data-account-card="${one}"]`).getAttribute('aria-current')) !== 'page') problems.push(`B248@${width}: card ${one} not highlighted`);
            const cardCash = (await page.locator(`[data-account-card="${one}"] [data-card-cash]`).innerText()).trim();
            const sectionText = (await page.locator(`[data-account-view="${one}"]:visible [data-composition="cash"]`).innerText()).trim();
            if (sectionText !== cardCash) problems.push(`B248@${width}: card cash ${cardCash} differs from visible cash ${sectionText}`);
            await shot('ledger-one');

            // B212: the watchlist switch, with the server slowed so the in-between state can be seen
            await page.goto(`${BASE}/watchlist`, { waitUntil: 'networkidle' });
            const link = page.locator('a[href^="/watchlist?list="]').first();
            if (!(await link.count())) problems.push(`B212@${width}: no named list link`);
            else {
                slow = true;
                const t0 = Date.now();
                await link.click({ noWaitAfter: true });
                const state = await page.evaluate(() => new Promise<{ cur: string | null; busy: string | null }>((r) => setTimeout(() => {
                    const a = document.querySelector('a[href^="/watchlist?list="]');
                    r({ cur: a?.getAttribute('aria-current') ?? null, busy: document.querySelector('[data-testid="list-body"]')?.getAttribute('aria-busy') ?? null });
                }, 60)));
                const ms = Date.now() - t0;
                if (state.cur !== 'page' || state.busy !== 'true') problems.push(`B212@${width}: after ${ms} ms aria-current=${state.cur} aria-busy=${state.busy}`);
                await shot('watchlist-switching');
                slow = false;
                await page.waitForURL(/list=/, { timeout: 10_000 });
                await page.waitForLoadState('networkidle');
                await page.waitForFunction(() => !document.querySelector('[data-testid="list-body"][aria-busy]'), null, { timeout: 10_000 }).catch(() => problems.push(`B212@${width}: still busy`));
                await shot('watchlist-switched');
            }
            for (const e of errors) problems.push(`@${width}: console error: ${e}`);
            await context.close();
        }
    } finally {
        await browser.close();
        try { if (server.pid) process.kill(-server.pid, 'SIGTERM'); } catch { server.kill('SIGTERM'); }
        await mongo.stop();
    }
    if (problems.length) {
        console.error(`[batch10] ${problems.length} problem(s):\n${problems.join('\n')}`);
        process.exit(1);
    }
    console.log('[batch10] B212, B222, B248 pass; screenshots done');
}

main().catch((e) => { console.error(e); process.exit(1); });
