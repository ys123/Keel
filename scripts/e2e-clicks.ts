// Every in-page switch answers a click at once and its navigation commits (2026-12-13 "tabs and cards don't respond").
//   npm run build && npx tsx scripts/e2e-clicks.ts [rounds] [outDir]
// Demo data, no outside service (same setup as e2e-batch10.ts). Each round opens the start page in a fresh browser
// context (the bug showed on the first click after a page load), clicks, then checks:
//   - within 300 ms the clicked control shows as selected (aria-selected / aria-current) or the URL already changed
//   - within 8 s the URL has the target and nothing under <main> says aria-busy
// The decision/watch switch also fires a counter; before the fix that was a server action and 5 of 12 switches hung.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { MongoClient } from 'mongodb';
import { chromium, type Browser } from 'playwright';
import { DEMO_USER, seedDemo } from './seed-demo';
import { PROFILE_TABS } from '../lib/profile-tabs';

const PORT = Number(process.env.E2E_PORT || 3125);
const BASE = `http://127.0.0.1:${PORT}`;
const ROUNDS = Number(process.argv[2] || 5);
const OUT = process.argv[3] || 'screens/clicks';
const UNSET = ['FINNHUB_API_KEY', 'FINNHUB_API_KEYS', 'NEXT_PUBLIC_FINNHUB_API_KEY', 'TIINGO_API_KEY', 'ALPHA_VANTAGE_API_KEY', 'NODEMAILER_EMAIL', 'NODEMAILER_PASSWORD', 'GOOGLE_CLIENT_ID', 'GITHUB_CLIENT_ID', 'CRON_SECRET', 'OWNER_EMAIL'];

type Case = { name: string; start: string; click: string; selected?: string; want: (u: URL) => boolean };

async function waitForServer(url: string, timeoutMs = 60_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
        try { if ((await fetch(url, { redirect: 'manual' })).status < 500) return; } catch { /* not up */ }
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('next start did not answer in time');
}

async function run(browser: Browser, state: Awaited<ReturnType<import('playwright').BrowserContext['storageState']>>, c: Case, problems: string[]) {
    let hung = 0, slow = 0;
    for (let i = 0; i < ROUNDS; i++) {
        const context = await browser.newContext({ storageState: state, viewport: { width: 1280, height: 900 }, locale: 'zh-CN', timezoneId: 'Asia/Singapore' });
        await context.route(() => true, (route) => (new URL(route.request().url()).origin !== BASE ? route.fulfill({ status: 204, body: '' }) : route.continue()));
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(String(e)));
        await page.goto(BASE + c.start, { waitUntil: 'networkidle' });
        const before = page.url();
        await page.click(c.click, { noWaitAfter: true });
        const quick = await page.waitForFunction(([sel, was]) => location.href !== was || (!!sel && !!document.querySelector(sel)), [c.selected ?? '', before] as const, { timeout: 300 }).then(() => true, () => false);
        if (!quick) slow++;
        const done = await page.waitForFunction(() => !document.querySelector('main [aria-busy="true"]'), null, { timeout: 8000 }).then(() => true, () => false)
            && await page.waitForURL((u) => c.want(u), { timeout: 8000 }).then(() => true, () => false);
        if (!done) {
            hung++;
            if (process.env.E2E_DIAG) console.log(`[diag] ${c.name}`, page.url(), await page.evaluate(() => [...document.querySelectorAll('[aria-busy="true"]')].map((e) => e.outerHTML.slice(0, 120))));
        }
        for (const e of errors) problems.push(`${c.name}: page error ${e}`);
        await context.close();
    }
    if (slow) problems.push(`${c.name}: ${slow}/${ROUNDS} clicks showed nothing within 300 ms`);
    if (hung) problems.push(`${c.name}: ${hung}/${ROUNDS} navigations never finished`);
    console.log(`[clicks] ${c.name}: ${ROUNDS - hung}/${ROUNDS} committed, ${ROUNDS - slow}/${ROUNDS} answered within 300 ms`);
}

async function main() {
    mkdirSync(OUT, { recursive: true });
    const mongo = await MongoMemoryServer.create();
    const uri = mongo.getUri('openstock-demo');
    const client = await new MongoClient(uri).connect();
    const { userId } = await seedDemo(client.db());
    const list = await client.db().collection('watchlistlists').insertOne({ userId, name: '分红', symbols: [{ symbol: 'SCHD', company: 'Schwab US Dividend Equity ETF', addedAt: new Date() }], createdAt: new Date() });
    await client.close();

    const env: NodeJS.ProcessEnv = { ...process.env, MONGODB_URI: uri, BETTER_AUTH_SECRET: 'e2e-screens-secret-0123456789abcdef0123', BETTER_AUTH_URL: BASE, PORT: String(PORT), NODE_ENV: 'production' };
    for (const k of UNSET) delete env[k];
    const server = spawn(process.execPath, [createRequire(import.meta.url).resolve('next/dist/bin/next'), 'start', '-p', String(PORT), '-H', '127.0.0.1'], { env, stdio: 'ignore', detached: true });
    const problems: string[] = [];
    const browser = await chromium.launch();
    try {
        await waitForServer(`${BASE}/sign-in`);
        const signIn = await browser.newContext();
        const res = await signIn.request.post(`${BASE}/api/auth/sign-in/email`, { data: { email: DEMO_USER.email, password: DEMO_USER.password }, headers: { origin: BASE } });
        if (!res.ok()) throw new Error(`sign-in failed: ${res.status()}`);
        const state = await signIn.storageState();
        // The Portfolios are created on first use (R60 migration): read their ids off the ledger cards
        const first = await signIn.newPage();
        await first.goto(`${BASE}/ledger`, { waitUntil: 'networkidle' });
        const ids = (await first.locator('[data-account-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-account-card')))).filter((x): x is string => !!x && x !== 'all');
        if (ids.length < 2) problems.push(`ledger shows ${ids.length} Portfolio cards`);
        for (const path of ['ledger', 'plan', 'performance']) {
            if (path !== 'ledger') await first.goto(`${BASE}/${path}`, { waitUntil: 'domcontentloaded' });
            const header = first.locator('main .finance-header');
            await header.locator('h1').waitFor({ state: 'visible' });
            if (await header.locator('a, button').count()) problems.push(`${path} repeats navigation in its title row`);
        }
        // A ledger drill-down still needs a way back to the exact filters, outside the page header.
        const previous = new URLSearchParams({ symbol: 'QQQI', kind: 'buy', source: 'manual' });
        const review = new URLSearchParams({ tab: 'cycles', ledger: previous.toString() });
        await first.goto(`${BASE}/performance?${review}`, { waitUntil: 'networkidle' });
        const back = first.locator('main [role="tabpanel"] a:visible');
        const restored = await back.evaluateAll((links, search) => links.some(link => {
            const url = new URL((link as HTMLAnchorElement).href);
            return url.pathname === '/ledger' && url.searchParams.get('tab') === 'records'
                && Object.entries(search).every(([key, value]) => url.searchParams.get(key) === value);
        }), Object.fromEntries(previous));
        if (!restored) problems.push('review lost the return link to the filtered ledger');
        await signIn.close();

        const cases: Case[] = [
            ...PROFILE_TABS.filter((t) => t !== 'plan').map((t): Case => ({ name: `profile tab ${t}`, start: '/profile?tab=plan', click: `#profile-tab-${t}`, selected: `#profile-tab-${t}[aria-selected="true"]`, want: (u) => u.searchParams.get('tab') === t })),
            ...ids.map((id): Case => ({ name: `ledger card ${id}`, start: '/ledger', click: `[data-account-card="${id}"]`, selected: `[data-account-card="${id}"][aria-current="page"]`, want: (u) => u.searchParams.get('account') === id })),
            { name: 'ledger card all', start: `/ledger?account=${ids[0]}`, click: '[data-account-card="all"]', selected: '[data-account-card="all"][aria-current="page"]', want: (u) => !u.searchParams.get('account') },
            { name: 'watchlist list', start: '/watchlist', click: `a[href="/watchlist?list=${list.insertedId}"]`, selected: `a[href="/watchlist?list=${list.insertedId}"][aria-current="page"]`, want: (u) => u.searchParams.get('list') === String(list.insertedId) },
            { name: 'stock view → watch', start: '/stocks/QQQI', click: '[data-view-toggle] a[href*="view=watch"]', selected: '[data-view-toggle] a[href*="view=watch"][aria-current="page"]', want: (u) => u.searchParams.get('view') === 'watch' },
            { name: 'stock view → plan', start: '/stocks/QQQI?view=watch', click: '[data-view-toggle] a[href*="view=plan"]', selected: '[data-view-toggle] a[href*="view=plan"][aria-current="page"]', want: (u) => u.searchParams.get('view') === 'plan' },
            { name: 'sidebar ledger → plan', start: '/ledger', click: 'aside a[href="/plan"]', want: (u) => u.pathname === '/plan' },
            { name: 'sidebar plan → ledger', start: '/plan', click: 'aside a[href="/ledger"]', want: (u) => u.pathname === '/ledger' },
            { name: 'sidebar dashboard → profile', start: '/dashboard', click: 'aside a[href="/profile"]', want: (u) => u.pathname === '/profile' },
        ];
        for (const c of cases) if (!process.env.E2E_ONLY || c.name.includes(process.env.E2E_ONLY)) await run(browser, state, c, problems);

        // The Portfolio source select is locked once there are records: it must look locked and say why
        const context = await browser.newContext({ storageState: state, viewport: { width: 1280, height: 900 }, locale: 'zh-CN' });
        const page = await context.newPage();
        await page.goto(`${BASE}/profile?tab=portfolio`, { waitUntil: 'networkidle' });
        const locked = await page.locator('[data-testid="portfolio-source"]').first().isDisabled();
        if (locked && !(await page.locator('[data-testid="portfolio-source-locked"]').count())) problems.push('portfolio source locked without the 已锁定 badge');
        await page.screenshot({ path: `${OUT}/profile-portfolio-1280.png`, fullPage: true });
        await context.close();
    } finally {
        await browser.close();
        try { if (server.pid) process.kill(-server.pid, 'SIGTERM'); } catch { server.kill('SIGTERM'); }
        await mongo.stop();
    }
    if (problems.length) {
        console.error(`[clicks] ${problems.length} problem(s):\n${problems.join('\n')}`);
        process.exit(1);
    }
    console.log('[clicks] every switch answered at once and committed');
}

main().catch((e) => { console.error(e); process.exit(1); });
