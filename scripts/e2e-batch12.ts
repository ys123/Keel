// Batch 12 (backlog 2026-12-17): the read-only ledger dashboard, Profile's data entry and the ETF pre-check pictures in
// a real browser, with demo data and no outside service (same setup as e2e-screens.ts).
//   npm run build && npx tsx scripts/e2e-batch12.ts [outDir]
// - LEDGER: /ledger "All" with the formula row (All = <name> + <name>), every dashboard picture, no data-entry form on the
//   page; a click on a Portfolio card shows that view at once and writes ?account=; no sideways scroll at 390 / 1280
// - PROFILE: seven tabs, CSV import on Broker, scoped statement and manual entry on Entry, Flex auto-reconciliation
// - PRECHECK: the ETF pre-check card as pictures (overlap bars, after-tax drawdown, 24 months of distributions, cost and
//   size); an ETF with no holdings data still shows the other three
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { MongoClient, type Db } from 'mongodb';
import { chromium } from 'playwright';
import { DEMO_USER, seedDemo } from './seed-demo';

const PORT = Number(process.env.E2E_PORT || 3126);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.argv[2] || 'screens/batch12';
const UNSET = ['FINNHUB_API_KEY', 'FINNHUB_API_KEYS', 'NEXT_PUBLIC_FINNHUB_API_KEY', 'TIINGO_API_KEY', 'ALPHA_VANTAGE_API_KEY', 'NODEMAILER_EMAIL', 'NODEMAILER_PASSWORD', 'GOOGLE_CLIENT_ID', 'GITHUB_CLIENT_ID', 'CRON_SECRET', 'OWNER_EMAIL'];
const ONLY = (process.env.E2E_ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);

async function waitForServer(url: string, timeoutMs = 60_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
        try { if ((await fetch(url, { redirect: 'manual' })).status < 500) return; } catch { /* not up */ }
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('next start did not answer in time');
}

/** The demo has an IBKR statement but no IBKR records: give it a deposit and two buys so "All" adds two Portfolios. */
async function seedIbkr(db: Db, userId: string) {
    const bars = await db.collection('market_daily_bars').find({ symbol: { $in: ['NVDA', 'MSFT'] } }).sort({ date: 1 }).toArray();
    const first = (s: string) => bars.find((b) => b.symbol === s)!;
    const mid = (s: string) => { const l = bars.filter((b) => b.symbol === s); return l[Math.floor(l.length / 2)]; };
    const stamp = { userId, createdAt: new Date(), updatedAt: new Date() };
    const d0 = first('NVDA').date as string;
    await db.collection('ledger_cash_flows').insertOne({ ...stamp, account: 'ibkr', postedDate: d0, effectiveDate: d0, type: 'deposit', symbol: '', amountCents: 120_000, action: 'Deposits/Withdrawals', description: 'DEMO IBKR DEPOSIT', sourceRef: 'demo:ibkr:dep', source: 'ibkr_flex' });
    const n = mid('NVDA');
    const m = mid('MSFT');
    await db.collection('ledger_fills').insertMany([
        { ...stamp, account: 'ibkr', postedDate: n.date, effectiveDate: n.date, symbol: 'NVDA', qty: 4, price: n.close, feesCents: 100, amountCents: -Math.round(4 * n.close * 100) - 100, action: 'BUY', description: 'DEMO NVDA', sourceRef: 'demo:ibkr:nvda', source: 'ibkr_flex' },
        { ...stamp, account: 'ibkr', postedDate: m.date, effectiveDate: m.date, symbol: 'MSFT', qty: 1, price: m.close, feesCents: 100, amountCents: -Math.round(m.close * 100) - 100, action: 'BUY', description: 'DEMO MSFT', sourceRef: 'demo:ibkr:msft', source: 'ibkr_flex' },
    ]);
}

async function main() {
    mkdirSync(OUT, { recursive: true });
    const mongo = await MongoMemoryServer.create();
    const uri = mongo.getUri('openstock-demo');
    const client = await new MongoClient(uri).connect();
    const db = client.db();
    await seedDemo(db);
    const user = await db.collection('user').findOne({ email: DEMO_USER.email });
    await seedIbkr(db, String(user!._id));
    // SCHD pays quarterly in this run (the demo bars have no SCHD distributions)
    const schd = await db.collection('market_daily_bars').find({ symbol: 'SCHD' }).sort({ date: 1 }).toArray();
    for (let k = 20; k < schd.length; k += 63) await db.collection('market_daily_bars').updateOne({ _id: schd[k]._id }, { $set: { divCash: 0.24 + (k % 4) * 0.01 } });
    // no Finnhub key here, so SCHD is known as a fund only through a policy version: an old, superseded one named it
    const v1 = await db.collection('policy_versions').findOne({ userId: String(user!._id), version: 1 });
    if (v1) {
        const old = new Date(v1.effectiveAt.getTime() - 30 * 86_400_000);
        const { _id: _drop, ...rest } = v1;
        void _drop;
        await db.collection('policy_versions').insertOne({ ...rest, version: 0, settings: { ...v1.settings, etfTargets: [{ symbol: 'QQQI', weight: 5_000 }, { symbol: 'SCHD', weight: 5_000 }] }, reason: 'e2e: an old version that named SCHD', createdAt: old, effectiveAt: old });
    }

    const env: NodeJS.ProcessEnv = { ...process.env, MONGODB_URI: uri, BETTER_AUTH_SECRET: 'e2e-batch12-secret-0123456789abcdef0123', BETTER_AUTH_URL: BASE, PORT: String(PORT), NODE_ENV: 'production' };
    for (const k of UNSET) delete env[k];
    const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next');
    const server = spawn(process.execPath, [nextBin, 'start', '-p', String(PORT), '-H', '127.0.0.1'], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const log: string[] = [];
    server.stdout?.on('data', (b) => log.push(String(b)));
    server.stderr?.on('data', (b) => log.push(String(b)));
    const problems: string[] = [];
    const browser = await chromium.launch();
    try {
        await waitForServer(`${BASE}/sign-in`);
        for (const width of [1280, 390]) {
            const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, deviceScaleFactor: 2, locale: 'zh-CN', timezoneId: 'Asia/Singapore' });
            await context.route((url) => url.origin !== BASE, (route) => route.fulfill({ status: 204, body: '' }));
            const page = await context.newPage();
            const errors: string[] = [];
            page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
            page.on('pageerror', (e) => errors.push(String(e)));
            const signIn = await page.request.post(`${BASE}/api/auth/sign-in/email`, { data: { email: DEMO_USER.email, password: DEMO_USER.password }, headers: { origin: BASE } });
            if (!signIn.ok()) throw new Error(`sign-in failed: ${signIn.status()}`);
            const shot = (name: string, full = true) => page.screenshot({ path: `${OUT}/${name}-${width}.png`, fullPage: full });
            const overflow = async (name: string) => {
                const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
                if (over > 0) problems.push(`${name}@${width}: scrolls sideways by ${over}px`);
            };
            const run = (id: string) => !ONLY.length || ONLY.includes(id);

            if (run('LEDGER')) {
                await page.goto(`${BASE}/ledger`, { waitUntil: 'networkidle' });
                const main = page.locator('main');
                const cards = await main.locator('[data-account-card]').count();
                if (cards !== 3) problems.push(`ledger@${width}: ${cards} cards (want All + 2)`);
                const formula = (await main.locator('[data-testid="account-cards"]').innerText()).replace(/\s+/g, ' ');
                if (!/=.*\+/.test(formula)) problems.push(`ledger@${width}: no "All = a + b" formula`);
                const all = main.locator('[data-account-view="all"]');
                for (const sel of ['[data-totals]', '[data-donut]', '[data-value-vs-invested] svg', '[data-holdings] [data-cost-bar]', '[data-return-bar]', '[data-sparkline]', '[data-flows] [data-updown]', '[data-recent]', '[data-dividends] [data-columns]', '[data-month-cells]', '[data-ring]']) {
                    if (!(await all.locator(sel).count())) problems.push(`ledger@${width}: All view lacks ${sel}`);
                }
                for (const form of ['input[type="file"]', 'form']) {
                    if (await main.locator(form).count()) problems.push(`ledger@${width}: a data-entry ${form} on the read-only ledger`);
                }
                if (!(await main.locator('[data-data-status]').count())) problems.push(`ledger@${width}: no data status line`);
                await overflow('ledger');
                // the app shell scrolls inside main, so a full-page shot stops at the viewport: shoot the parts
                await shot('ledger-all-top', false);
                await page.setViewportSize({ width, height: 4200 });
                await all.screenshot({ path: `${OUT}/ledger-all-dashboard-${width}.png` });
                await main.locator('#ledger-tab-records').click();
                await main.locator('#records').screenshot({ path: `${OUT}/ledger-records-title-${width}.png` });
                await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
                await main.locator('#records').scrollIntoViewIfNeeded();
                await shot('ledger-all-details', false);
                await main.locator('#ledger-tab-assets').click();
                // a Portfolio card switches at once, in the browser
                const t0 = Date.now();
                await main.locator('[data-account-card="ibkr"]').click();
                await page.waitForFunction(() => !document.querySelector('[data-account-view="ibkr"]')?.hasAttribute('hidden'), null, { timeout: 2000 }).catch(() => problems.push(`ledger@${width}: IBKR view not shown after a click`));
                const ms = Date.now() - t0;
                if (!page.url().includes('account=ibkr')) problems.push(`ledger@${width}: ?account= not written`);
                if (await main.locator('[data-account-view="all"]').isVisible()) problems.push(`ledger@${width}: All still visible after picking IBKR`);
                console.log(`[e2e:batch12] ledger card switch ${ms} ms @${width}`);
                await page.setViewportSize({ width, height: 4200 });
                await main.locator('[data-account-view="ibkr"]').screenshot({ path: `${OUT}/ledger-ibkr-dashboard-${width}.png` });
                await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
                // its "Enter data in Profile →" opens Profile's broker tab
                const href = await main.locator('[data-data-status="schwab"] a').getAttribute('href');
                if (href !== '/profile?tab=broker#data-in-schwab') problems.push(`ledger@${width}: data status links to ${href}`);
                for (const e of errors.splice(0)) problems.push(`ledger@${width}: console error: ${e}`);
            }
            if (run('PROFILE')) {
                await page.goto(`${BASE}/profile?tab=broker#data-in-schwab`, { waitUntil: 'networkidle' });
                const main = page.locator('main');
                if (await main.locator('#profile-tabs [role="tab"]').count() !== 7) problems.push(`profile@${width}: expected seven tabs`);
                if (await main.locator('#statement-schwab, #manual-entry').count()) problems.push(`profile@${width}: entry forms mounted on broker`);
                for (const sel of ['[data-method="broker-connection"]', '#data-in-schwab input[type="file"]', '#data-in-schwab a[href*="tab=entry"]']) {
                    if (!(await main.locator(sel).count())) problems.push(`profile@${width}: missing ${sel}`);
                }
                if (await main.locator('#data-in-ibkr').count()) problems.push(`profile@${width}: IBKR got a CSV block`);
                await overflow('profile');
                await shot('profile-broker-top', false);
                await page.setViewportSize({ width, height: 3600 });
                await shot('profile-broker', false);
                await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
                await main.locator('#data-in-schwab a[href*="tab=entry"]').click();
                await main.locator('#statement-schwab form').waitFor({ state: 'visible' });
                const account = main.locator('[data-testid="manual-portfolio"]');
                if (await account.inputValue() !== 'schwab') problems.push(`profile@${width}: wrong account for statement`);
                await overflow('statement');
                await main.locator('#manual-entry button[aria-controls="manual-fields"]').click();
                await main.locator('#manual-entry form').waitFor({ state: 'visible' });
                const ticker = main.locator('#manual-entry input[maxlength="10"]');
                await ticker.fill('ABC');
                await account.selectOption('ibkr');
                await main.locator('#statement-ibkr').waitFor();
                if (await main.locator('#statement-ibkr form').count() || await ticker.inputValue()) problems.push(`profile@${width}: Flex retained CSV fields or a draft`);
                await overflow('entry');
                await shot('profile-entry', false);
                await account.selectOption('schwab');
                await main.locator('#statement-schwab').waitFor();
                if (await ticker.inputValue() !== 'ABC') problems.push(`profile@${width}: lost the original portfolio draft`);
                await page.goto(`${BASE}/profile?tab=broker#statement-schwab`, { waitUntil: 'networkidle' });
                await main.locator('#statement-schwab form').waitFor({ state: 'visible' });
                if (await account.inputValue() !== 'schwab') problems.push(`profile@${width}: legacy link lost its account`);
                for (const e of errors.splice(0)) problems.push(`profile@${width}: console error: ${e}`);
            }
            if (run('PRECHECK')) {
                // the stock page of an ETF out of the basket folds the pre-check; open it
                await page.goto(`${BASE}/stocks/SCHD`, { waitUntil: 'networkidle' });
                const det = page.locator('[data-etf-precheck-details]');
                if (await det.count()) {
                    await det.locator('summary').click();
                    await page.waitForSelector('[data-etf-precheck]', { timeout: 15_000 }).catch(() => problems.push(`precheck@${width}: card did not load`));
                    const card = page.locator('[data-etf-precheck]');
                    for (const sel of ['[data-precheck="overlap"]', '[data-precheck="drawdown"] svg', '[data-precheck="distributions"] [data-dist-bars]', '[data-precheck="cost"] [data-cost-meter]']) {
                        if (!(await card.locator(sel).count())) problems.push(`precheck@${width}: missing ${sel}`);
                    }
                    await card.scrollIntoViewIfNeeded();
                    await card.screenshot({ path: `${OUT}/precheck-schd-${width}.png` });
                } else problems.push(`precheck@${width}: no pre-check on SCHD's page`);
                for (const e of errors.splice(0)) problems.push(`precheck@${width}: console error: ${e}`);
            }
            await context.close();
        }
    } finally {
        await browser.close();
        try { if (server.pid) process.kill(-server.pid, 'SIGTERM'); } catch { server.kill('SIGTERM'); }
        await client.close();
        await mongo.stop();
    }
    if (problems.length) {
        console.error(`[e2e:batch12] ${problems.length} problem(s):\n${problems.join('\n')}`);
        if (process.env.E2E_SHOW_SERVER_LOG) console.error(log.join(''));
        process.exit(1);
    }
    console.log(`[e2e:batch12] ok, screenshots in ${OUT}/`);
}

main().catch((e) => { console.error(e); process.exit(1); });
