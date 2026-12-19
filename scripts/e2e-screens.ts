// R24: screenshots of the real pages with demo data, no API key and no outside service.
//
//   npm run e2e:screens        (builds first; screenshots land in screens/, which git ignores)
//
// Starts MongoDB in memory (mongodb-memory-server-core downloads the mongod binary on first use), seeds it (scripts/seed-demo.ts), runs
// `next start` against it with every provider key unset, signs in as the demo user and screenshots ten pages at 375,
// 1280 and 1440 px (30 screenshots: R24's six pages, R31's three and R53's guide). Every request to another host is answered empty by the browser itself, so outside scripts
// never load. Fails when a page scrolls sideways, logs a console error or asks an outside chart service for anything,
// when a watch page shows order information, or when a stock page opens on the wrong view.

import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { MongoClient } from 'mongodb';
import { chromium, type Page } from 'playwright';
import { DEMO_USER, seedDemo } from './seed-demo';

export const PAGES = [
    { name: 'overview', path: '/dashboard' },
    { name: 'plan', path: '/plan' },
    { name: 'ledger', path: '/ledger' },
    { name: 'performance', path: '/performance' },
    { name: 'watchlist', path: '/watchlist' },
    { name: 'profile', path: '/profile' },
    // R31: the decision view (QQQI, in the plan), the watch view (SCHD, out of it) and the watch page
    { name: 'stock-qqqi', path: '/stocks/QQQI' },
    { name: 'stock-schd', path: '/stocks/SCHD' },
    { name: 'market', path: '/market' },
    // R53: the user guide (its own page, no sidebar)
    { name: 'guide', path: '/guide' },
] as const;

// R30 (B94): pages that must show no order information inside the page body (the sidebar's link to the order page
// is navigation, not part of the page)
const WATCH_PAGES = new Set(['/stocks/SCHD', '/market']);
const ORDER_WORDS = /限价|股数|本周下单|下单卡/;
// R46: parts batch 8 added (R49 protocol, R47/R50 cycle review, annual review, R41 reconcile history)
const PAGE_PARTS: Record<string, string[]> = {
    '/performance': ['[data-protocol]', '[data-cycle-review]', '[data-annual-review]'],
    '/ledger': ['[data-reconcile-history]'],
    // R53: the guide's hero, section heads, the storage table's badges and the contents
    '/guide': ['[data-guide-hero]', '[data-section-head]', '[data-badge="stored"]', '[data-guide-toc]'],
};
export const WIDTHS = [375, 1280, 1440] as const;
const PORT = Number(process.env.E2E_PORT || 3123);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = 'screens';

// Keys and services the app could reach: all unset, so nothing leaves this machine
const UNSET = ['FINNHUB_API_KEY', 'FINNHUB_API_KEYS', 'NEXT_PUBLIC_FINNHUB_API_KEY', 'TIINGO_API_KEY', 'ALPHA_VANTAGE_API_KEY', 'NODEMAILER_EMAIL', 'NODEMAILER_PASSWORD', 'GOOGLE_CLIENT_ID', 'GITHUB_CLIENT_ID', 'CRON_SECRET', 'OWNER_EMAIL'];

async function waitForServer(url: string, child: ChildProcess, timeoutMs = 60_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
        if (child.exitCode !== null) throw new Error(`next start exited with ${child.exitCode}`);
        try {
            const res = await fetch(url, { redirect: 'manual' });
            if (res.status < 500) return;
        } catch { /* not up yet */ }
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('next start did not answer in time');
}

/** No sideways scrolling at this width. */
const horizontalOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function main() {
    mkdirSync(OUT, { recursive: true });
    const mongo = await MongoMemoryServer.create();
    const uri = mongo.getUri('openstock-demo');
    const client = await new MongoClient(uri).connect();
    await seedDemo(client.db());
    await client.close();

    const env: NodeJS.ProcessEnv = { ...process.env, MONGODB_URI: uri, BETTER_AUTH_SECRET: 'e2e-screens-secret-0123456789abcdef0123', BETTER_AUTH_URL: BASE, PORT: String(PORT), NODE_ENV: 'production' };
    for (const k of UNSET) delete env[k];
    // R46: run the next binary directly in its own process group, so stopping it stops next-server too (through npx
    // the SIGTERM reached only npx and next-server kept running)
    const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next');
    const server = spawn(process.execPath, [nextBin, 'start', '-p', String(PORT), '-H', '127.0.0.1'], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const serverLog: string[] = [];
    server.stdout?.on('data', (b) => serverLog.push(String(b)));
    server.stderr?.on('data', (b) => serverLog.push(String(b)));

    const problems: string[] = [];
    const browser = await chromium.launch();
    try {
        await waitForServer(`${BASE}/sign-in`, server);
        for (const width of WIDTHS) {
            const context = await browser.newContext({ viewport: { width, height: width < 600 ? 812 : 900 }, locale: 'zh-CN', timezoneId: 'Asia/Singapore' });
            // Anything not this app gets an empty answer from the browser: no outside service, no network error
            // R28 (B80): no page may ask an outside chart service for anything
            const chartCalls: string[] = [];
            await context.route((url) => url.origin !== BASE, (route) => {
                if (/(^|\.)tradingview\.com$/i.test(new URL(route.request().url()).hostname)) chartCalls.push(route.request().url());
                return route.fulfill({ status: 204, body: '' });
            });
            const page = await context.newPage();
            const errors: string[] = [];
            page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
            page.on('pageerror', (e) => errors.push(String(e)));

            const signIn = await page.request.post(`${BASE}/api/auth/sign-in/email`, { data: { email: DEMO_USER.email, password: DEMO_USER.password }, headers: { origin: BASE } });
            if (!signIn.ok()) throw new Error(`sign-in failed: ${signIn.status()} ${await signIn.text()}`);

            for (const { name, path } of PAGES) {
                errors.length = 0;
                await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
                if (new URL(page.url()).pathname !== path) problems.push(`${name}@${width}: landed on ${page.url()}`);
                await page.waitForTimeout(500);
                if (path === '/dashboard') {
                    const root = page.locator('[data-overview]');
                    const next = root.locator('[data-next]');
                    const account = root.locator('[data-account]');
                    const execution = await root.evaluate(el => [el, ...el.querySelectorAll('*')].some(node =>
                        node.getAttributeNames().some(k => k.startsWith('data-order-'))));
                    if (execution || /限价|股数|复制|\$[0-9]/.test(await next.innerText())) problems.push(`B311: execution details at ${width}`);
                    const [a, b] = await Promise.all([next.boundingBox(), account.boundingBox()]);
                    if (!a || !b || (width < 900 ? a.y + a.height > b.y + 1 : a.x < b.x + b.width - 1)) problems.push(`B320: wrong card order at ${width}`);
                    const expand = root.locator('[data-deferred] button');
                    if (await expand.count()) await expand.click();
                    const held = root.locator('[data-holding]');
                    if (await held.count() !== 1 || await held.first().getAttribute('data-holding') !== 'QQQI') problems.push('B312: demo holding mismatch');
                }
                const file = `${OUT}/${name}-${width}.png`;
                await page.screenshot({ path: file, fullPage: true });
                const over = await horizontalOverflow(page);
                if (over > 0) problems.push(`${name}@${width}: scrolls sideways by ${over}px`);
                for (const e of errors) problems.push(`${name}@${width}: console error: ${e}`);
                if (WATCH_PAGES.has(path)) {
                    const body = page.locator('main');
                    const text = await body.innerText();
                    if (ORDER_WORDS.test(text)) problems.push(`${name}@${width}: order words on a watch page`);
                    if (await body.locator('a[href^="/plan"], [data-limit], [data-chart="decision"]').count()) problems.push(`${name}@${width}: order link, limit or decision chart on a watch page`);
                    if (!(await body.locator('[data-chart="watch"]').count())) problems.push(`${name}@${width}: no watch chart`);
                }
                if (path === '/stocks/QQQI' && !(await page.locator('main [data-chart="decision"]').count())) problems.push(`${name}@${width}: no decision chart`);
                // R46: batch 8's review numbers and checks are on their pages
                for (const sel of PAGE_PARTS[path] ?? []) {
                    if (!(await page.locator(`main ${sel}`).count())) problems.push(`${name}@${width}: missing ${sel}`);
                }
                if (path === '/stocks/QQQI' && !(await page.locator('main').innerText()).includes('按账本实际到账')) problems.push(`${name}@${width}: decision chart legend does not use the ledger's distributions`);
                for (const u of chartCalls.splice(0)) problems.push(`${name}@${width}: outside chart request: ${u}`);
                console.log(`[e2e:screens] ${file}${over > 0 ? ` (overflow ${over}px)` : ''}${errors.length ? ` (${errors.length} console errors)` : ''}`);
            }
            await context.close();
        }
    } finally {
        await browser.close();
        try { if (server.pid) process.kill(-server.pid, 'SIGTERM'); } catch { server.kill('SIGTERM'); }
        await mongo.stop();
    }
    if (problems.length) {
        console.error(`[e2e:screens] ${problems.length} problem(s):\n${problems.join('\n')}`);
        if (process.env.E2E_SHOW_SERVER_LOG) console.error(serverLog.join(''));
        process.exit(1);
    }
    console.log(`[e2e:screens] ${PAGES.length * WIDTHS.length} screenshots in ${OUT}/, no sideways scroll, no console errors`);
}

if (process.argv[1] && /e2e-screens\.ts$/.test(process.argv[1])) {
    main().catch((e) => { console.error(e); process.exit(1); });
}
