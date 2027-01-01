// Build first, then run with tsx scripts/e2e-schwab.ts [screenshot directory].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { MongoClient } from 'mongodb';
import { chromium, type Browser } from 'playwright';
import { DEMO_USER, seedDemo } from './seed-demo';

async function run() {
    const port = process.env.E2E_PORT || '3197';
    const base = 'http://127.0.0.1:' + port;
    const out = process.argv[2] || 'screens/schwab';
    mkdirSync(out, { recursive: true });
    const mongo = await MongoMemoryServer.create();
    const uri = mongo.getUri('schwab-demo');
    const client = new MongoClient(uri);
    const env = {
        PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production' as const, NEXT_TELEMETRY_DISABLED: '1',
        MONGODB_URI: uri, BETTER_AUTH_URL: base, BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
        SECRETS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    };
    const withoutMasterKey = process.env.E2E_NO_MASTER_KEY === '1';
    if (withoutMasterKey) env.SECRETS_ENCRYPTION_KEY = '';
    const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', port], { env });
    let browser: Browser | undefined;
    let logs = '';
    server.stdout.on('data', chunk => { logs += chunk; });
    server.stderr.on('data', chunk => { logs += chunk; });
    const key = randomBytes(16).toString('hex');
    const secret = randomBytes(20).toString('hex');
    const check = (data: string) => {
        for (const value of [key, secret, DEMO_USER.password, env.SECRETS_ENCRYPTION_KEY]) assert(!value || !data.includes(value), 'Unexpected secret disclosure');
    };
    try {
        await client.connect();
        const db = client.db();
        const { userId } = await seedDemo(db);
        for (let i = 0; ; i++) {
            if (i > 100 || server.exitCode !== null) throw Error('Could not start local Keel');
            if ((await fetch(base + '/sign-in').catch(() => null))?.ok) break;
            await sleep(300);
        }
        browser = await chromium.launch();
        const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1366, height: 940 } });
        page.setDefaultTimeout(9000);
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.name));
        await page.route(url => url.origin !== base, r => r.abort());
        const login = await page.request.post(base + '/api/auth/sign-in/email', {
            headers: { origin: base }, data: { email: DEMO_USER.email, password: DEMO_USER.password },
        });
        assert(login.ok());
        await page.goto(base + '/profile?tab=broker', { waitUntil: 'networkidle' });
        const method = async (id: string) => {
            const toggle = page.locator('.broker-toggle');
            if (await toggle.isVisible()) await toggle.click();
            await page.locator(`[data-method="${id}"]`).click();
        };
        await method('schwab-api');
        const panel = page.locator('#schwab-api');
        const click = (name: string) => panel.getByRole('button', { name, exact: true }).click();
        const wait = (text: string) => panel.getByText(text, { exact: true }).waitFor();
        const fill = async (s: string, pw: string) => {
            await panel.locator('#schwab-app-key').fill(key);
            await panel.locator('#schwab-app-secret').fill(s);
            await panel.locator('#keel-confirm').fill(pw);
            await click('加密保存');
        };
        const screenshot = async (name: string) => {
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
            await page.screenshot({ path: out + '/' + name + '.png' });
        };
        const importAndReplay = async () => {
            await method('broker-csv');
            assert.equal(await panel.count(), 0);
            const csv = page.locator('[data-data-in]').first();
            const cash = db.collection('ledger_cash_flows');
            const initialCash = await cash.countDocuments();
            const before = await db.collection('ledger_fills').countDocuments();
            await csv.locator('input[type=file]').setInputFiles('__tests__/fixtures/schwab-history-synthetic.csv');
            // Match the new result, not the pre-existing "last import" subtitle.
            await csv.getByText('新增 6 条，0 条已存在', { exact: true }).waitFor();
            const count = await db.collection('ledger_fills').countDocuments();
            assert.equal(count, before + 2);
            assert.equal(await cash.countDocuments(), initialCash + 4);
            const flows = await cash.find().sort({ _id: 1 }).toArray();
            await csv.locator('input[type=file]').setInputFiles('__tests__/fixtures/schwab-history-synthetic.csv');
            await csv.getByText('新增 0 条，6 条已存在', { exact: true }).waitFor();
            assert.equal(await db.collection('ledger_fills').countDocuments(), count);
            assert.deepEqual(await cash.find().sort({ _id: 1 }).toArray(), flows);
            await method('schwab-api');
            return { count, flows };
        };
        if (withoutMasterKey) {
            await panel.getByText(/SECRETS_ENCRYPTION_KEY/).waitFor();
            assert.equal(await panel.locator('input').count(), 0);
            await importAndReplay();
            assert.equal(await db.collection('schwab_connections').countDocuments(), 0);
            assert.deepEqual(errors, []);
            console.log('PASS: missing encryption key disables credential entry and preserves CSV import and replay');
            return;
        }
        await wait('未配置');
        assert.equal(await panel.locator('input[type=password]').count(), 3);
        await screenshot('desktop');
        await page.setViewportSize({ width: 390, height: 990 });
        await page.waitForFunction(() => (document.querySelector('.sidebar')?.getBoundingClientRect().right ?? 0) <= 1);
        await panel.locator('#schwab-app-key').click({ trial: true });
        await screenshot('mobile');
        await panel.locator('#schwab-app-key').fill(key);
        await method('broker-connection');
        await page.locator('#ibkr').waitFor();
        assert.equal(await panel.count(), 0);
        await method('schwab-api');
        assert.equal(await panel.locator('#schwab-app-key').inputValue(), '');
        await page.setViewportSize({ width: 1366, height: 940 });
        await page.reload({ waitUntil: 'networkidle' });
        await fill(secret, 'wrong-password');
        await panel.getByRole('alert').waitFor();
        assert.equal(await db.collection('schwab_connections').countDocuments(), 0);
        await fill(secret, DEMO_USER.password);
        await wait('已加密保存');
        const first = await db.collection('schwab_connections').findOne({});
        assert(first?.ciphertext);
        check(JSON.stringify(first));
        const response = await page.reload({ waitUntil: 'networkidle' });
        check(await response!.text());
        await wait('已加密保存');
        assert.equal(await panel.locator('input').count(), 0);
        await screenshot('saved');
        check(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href])));
        check(JSON.stringify(await page.context().cookies()));
        await click('更换凭据');
        await panel.locator('#schwab-app-key').fill(key);
        await click('取消');
        assert.equal(await panel.locator('input').count(), 0);
        await click('更换凭据');
        assert.equal(await panel.locator('#schwab-app-key').inputValue(), '');
        await fill(secret + 'new', DEMO_USER.password);
        await wait('更换凭据');
        assert.notEqual((await db.collection('schwab_connections').findOne({}))?.ciphertext, first.ciphertext);
        const { count, flows } = await importAndReplay();
        await click('删除凭据');
        await click('取消');
        await wait('已加密保存');
        await click('删除凭据');
        await panel.locator('#keel-confirm').fill(DEMO_USER.password);
        await click('确认删除');
        await wait('未配置');
        assert.equal(await db.collection('schwab_connections').countDocuments(), 0);
        assert.equal(await db.collection('ledger_fills').countDocuments(), count);
        assert.deepEqual(await db.collection('ledger_cash_flows').find().sort({ _id: 1 }).toArray(), flows);
        // The CSV destination is explicit when names collide. A stale deep link must never import to a fallback.
        await db.collection('portfolios').insertMany(['demo_a', 'demo_b'].map((id, index) => ({
            userId, id, name: '同名组合', source: 'schwab_csv', role: 'record', currency: 'USD', order: 10 + index,
            archivedAt: null, createdAt: new Date(), updatedAt: new Date(),
        })));
        await page.goto(base + '/profile?tab=broker', { waitUntil: 'networkidle' });
        const picker = page.locator('.broker-detail select');
        assert.equal(await picker.inputValue(), '');
        assert.equal(await page.locator('.broker-detail input[type=file]').count(), 0);
        await picker.selectOption('demo_b');
        await page.locator('#data-in-demo_b input[type=file]').setInputFiles('__tests__/fixtures/schwab-history-synthetic.csv');
        await page.locator('#data-in-demo_b').getByText('新增 6 条，0 条已存在', { exact: true }).waitFor();
        assert.equal(await db.collection('ledger_fills').countDocuments({ account: 'demo_b' }), 2);
        assert.equal(await db.collection('ledger_cash_flows').countDocuments({ account: 'demo_b' }), 4);
        assert.equal(await db.collection('ledger_fills').countDocuments({ account: 'demo_a' }), 0);
        assert.equal(await db.collection('ledger_cash_flows').countDocuments({ account: 'demo_a' }), 0);
        await page.reload({ waitUntil: 'networkidle' });
        assert.equal(await picker.inputValue(), 'demo_b');
        await page.goto(base + '/profile?tab=broker#data-in-archived');
        await page.locator('.broker-detail [role=alert]').waitFor();
        assert.equal(await page.locator('.broker-detail input[type=file]').count(), 0);
        await page.locator('#broker-list input').fill('Schwab API');
        assert.equal(await page.locator('[data-method]').count(), 1);
        await method('schwab-api');
        await wait('未配置');
        console.log('PASS: multiple CSV destinations, matching names, reload, stale links and broker search');
        // Revoke this synthetic session while the old form is still open.
        // The demo sign-up may also have created a session for the same account.
        assert((await db.collection('session').deleteMany({})).deletedCount > 0);
        assert.equal(await db.collection('session').countDocuments(), 0);
        await fill(secret, DEMO_USER.password);
        await Promise.race([panel.getByText('请重新登录 Keel。').waitFor(), page.waitForURL('**/sign-in**')]);
        assert.equal(await db.collection('schwab_connections').countDocuments(), 0);
        check(JSON.stringify(await db.collection('audit_events').find().toArray()));
        check(logs);
        assert.deepEqual(errors, []);
        console.log('PASS: desktop, mobile, wrong password, save, reload, replace, CSV import and replay, cancel, delete, revoked session, no disclosure');
    } finally {
        await browser?.close();
        server.kill('SIGTERM');
        await client.close();
        await mongo.stop();
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
