// Browser check for the 2026-12-15 test report fixes, the way the router serves the app: the server listens on
// 0.0.0.0 and the browser opens it at the machine's LAN address (not localhost), BETTER_AUTH_URL set to that address.
//   npm run build && npx tsx scripts/e2e-test-report.ts [outDir]
// Checks: no non-2xx /api/background on the main pages (BUG-01), /plan shows the saved policy (ladder · fractional)
// (BUG-02), the palette finds a watchlist symbol (BUG-03), the sidebar's Watching rows are tighter (user, 2026-12-16).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { MongoClient } from 'mongodb';
import { chromium } from 'playwright';
import { DEMO_USER, seedDemo } from './seed-demo';

const PORT = Number(process.env.E2E_PORT || 3127);
// Network enumeration can be denied in isolated CI runners. Exercise all other checks on loopback.
function lanAddress() {
    try {
        return Object.values(networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)?.address;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).syscall !== 'uv_interface_addresses') throw error;
        return undefined;
    }
}
const lan = lanAddress();
const BASE = `http://${lan ?? '127.0.0.1'}:${PORT}`;
const OUT = process.argv[2] || 'screens/test-report';
const UNSET = ['FINNHUB_API_KEY', 'FINNHUB_API_KEYS', 'NEXT_PUBLIC_FINNHUB_API_KEY', 'TIINGO_API_KEY', 'ALPHA_VANTAGE_API_KEY', 'NODEMAILER_EMAIL', 'NODEMAILER_PASSWORD', 'GOOGLE_CLIENT_ID', 'GITHUB_CLIENT_ID', 'CRON_SECRET', 'OWNER_EMAIL'];

async function waitForServer(url: string, timeoutMs = 60_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
        try { if ((await fetch(url, { redirect: 'manual' })).status < 500) return; } catch { /* not up */ }
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('next start did not answer in time');
}

async function main() {
    if (!lan) console.warn('[test-report] no LAN address found; using 127.0.0.1 (BUG-01 is not exercised)');
    mkdirSync(OUT, { recursive: true });
    const mongo = await MongoMemoryServer.create();
    const uri = mongo.getUri('openstock-demo');
    const client = await new MongoClient(uri).connect();
    const { userId } = await seedDemo(client.db());
    await client.db().collection('policy_versions').updateOne({ userId, version: 1 }, { $set: { 'settings.orderType': 'ladder', 'settings.shares': 'frac' } });
    await client.close();

    const env: NodeJS.ProcessEnv = { ...process.env, MONGODB_URI: uri, BETTER_AUTH_SECRET: 'e2e-screens-secret-0123456789abcdef0123', BETTER_AUTH_URL: BASE, PORT: String(PORT), NODE_ENV: 'production' };
    for (const k of UNSET) delete env[k];
    const server = spawn(process.execPath, [createRequire(import.meta.url).resolve('next/dist/bin/next'), 'start', '-p', String(PORT), '-H', lan ?? '127.0.0.1'], { env, stdio: 'ignore', detached: true });
    const problems: string[] = [];
    const browser = await chromium.launch();
    try {
        await waitForServer(`${BASE}/sign-in`);
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, locale: 'zh-CN', timezoneId: 'UTC' });
        const res = await ctx.request.post(`${BASE}/api/auth/sign-in/email`, { data: { email: DEMO_USER.email, password: DEMO_USER.password }, headers: { origin: BASE } });
        if (!res.ok()) throw new Error(`sign-in failed: ${res.status()} (trusted origins?)`);
        await ctx.route(() => true, (route) => (new URL(route.request().url()).origin !== BASE ? route.fulfill({ status: 204, body: '' }) : route.continue()));
        const page = await ctx.newPage();
        const bad: string[] = [];
        let calls = 0;
        page.on('response', (r) => {
            if (!r.url().endsWith('/api/background')) return;
            calls++;
            if (r.status() >= 300) bad.push(`${new URL(page.url()).pathname} → ${r.status()}`);
        });
        for (const path of ['/dashboard', '/plan', '/watchlist', '/ledger', '/performance', '/market', '/stocks/QQQI', '/profile?tab=data']) {
            await page.goto(BASE + path, { waitUntil: 'networkidle' });
            await page.waitForTimeout(800);
        }
        console.log(`[test-report] /api/background: ${calls} calls, ${bad.length} not 2xx`);
        if (!calls) problems.push('no /api/background call seen');
        if (bad.length) problems.push(`/api/background refused: ${bad.join(', ')}`);

        await page.goto(`${BASE}/plan`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(1500);
        const rules = await page.locator('[data-testid="rules-line"]').innerText();
        console.log(`[test-report] rules line: ${rules}`);
        if (!/地板阶梯|ladder/i.test(rules) || !/碎股|fraction/i.test(rules)) problems.push(`/plan rules line is not the saved policy: ${rules}`);
        if (/还没有保存策略/.test(rules)) problems.push('/plan says no policy saved');
        await page.screenshot({ path: `${OUT}/plan-1280.png`, fullPage: true });

        await page.goto(`${BASE}/dashboard`, { waitUntil: 'networkidle' });
        await page.click('aside .side-cta');
        await page.keyboard.type('NVD');
        await page.waitForTimeout(1500);
        const found = await page.locator('.search-item').allInnerTexts();
        console.log(`[test-report] search "NVD": ${found.length} results; ${await page.locator('[data-search-failed]').count() ? 'failure note shown' : 'no failure note'}`);
        if (!found.some((t) => t.includes('NVDA'))) problems.push('search for NVD did not list NVDA from the watchlist');
        await page.screenshot({ path: `${OUT}/search-1280.png` });
        await page.keyboard.press('Escape');

        const rowH = await page.locator('aside ul li a').first().evaluate((e) => e.getBoundingClientRect().height);
        console.log(`[test-report] Watching row height: ${rowH}px`);
        if (rowH > 26) problems.push(`Watching rows are ${rowH}px, want the tighter h-7 (24.5 px at the 14 px root)`);
        await page.locator('aside').screenshot({ path: `${OUT}/sidebar.png` });

        await page.goto(`${BASE}/performance`, { waitUntil: 'networkidle' });
        await page.screenshot({ path: `${OUT}/performance-1280.png`, fullPage: true });
        await page.goto(`${BASE}/ledger`, { waitUntil: 'networkidle' });
        await page.screenshot({ path: `${OUT}/ledger-1280.png`, fullPage: true });
        const title = await (await page.goto(`${BASE}/watchlist`, { waitUntil: 'networkidle' }), page.title());
        if (title !== '自选 | Keel') problems.push(`watchlist title "${title}"`);

        const phone = await browser.newContext({ storageState: await ctx.storageState(), viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, locale: 'zh-CN', isMobile: true });
        const p2 = await phone.newPage();
        await p2.goto(`${BASE}/ledger`, { waitUntil: 'networkidle' });
        await p2.screenshot({ path: `${OUT}/ledger-375.png`, fullPage: true });
        await p2.goto(`${BASE}/plan`, { waitUntil: 'networkidle' });
        await p2.waitForTimeout(1000);
        await p2.screenshot({ path: `${OUT}/plan-375.png`, fullPage: true });
        await phone.close();
        await ctx.close();
    } finally {
        await browser.close();
        try { if (server.pid) process.kill(-server.pid, 'SIGTERM'); } catch { server.kill('SIGTERM'); }
        await mongo.stop();
    }
    if (problems.length) {
        console.error(`[test-report] ${problems.length} problem(s):\n${problems.join('\n')}`);
        process.exit(1);
    }
    console.log('[test-report] all checks passed');
}

main().catch((e) => { console.error(e); process.exit(1); });
