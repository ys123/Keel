// Batch 11 (README §15): the watch page in a real browser, with demo data and no outside service (same setup as
// e2e-batch10.ts).   npm run build && npx tsx scripts/e2e-batch11.ts [outDir]
// Each check is a function below; E2E_ONLY=B257,B262 runs some of them.
// - B257: the full-screen button puts the chart panel in document.fullscreenElement; Esc leaves it
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { MongoClient, type Db } from 'mongodb';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { DEMO_USER, seedDemo } from './seed-demo';

const PORT = Number(process.env.E2E_PORT || 3125);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.argv[2] || 'screens/batch11';
const UNSET = ['FINNHUB_API_KEY', 'FINNHUB_API_KEYS', 'NEXT_PUBLIC_FINNHUB_API_KEY', 'TIINGO_API_KEY', 'ALPHA_VANTAGE_API_KEY', 'NODEMAILER_EMAIL', 'NODEMAILER_PASSWORD', 'GOOGLE_CLIENT_ID', 'GITHUB_CLIENT_ID', 'CRON_SECRET', 'OWNER_EMAIL'];
const ONLY = (process.env.E2E_ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);

type Ctx = { page: Page; context: BrowserContext; db: Db; userId: string; width: number; problems: string[]; shot: (name: string) => Promise<void> };
type Check = { id: string; widths: number[]; run: (c: Ctx) => Promise<void> };

async function waitForServer(url: string, timeoutMs = 60_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
        try { if ((await fetch(url, { redirect: 'manual' })).status < 500) return; } catch { /* not up */ }
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('next start did not answer in time');
}

const openMarket = async (page: Page, query = '') => {
    await page.goto(`${BASE}/market${query}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-chart="watch"]', { timeout: 20_000 });
};

const CHECKS: Check[] = [
    {
        id: 'B257', widths: [1280], run: async ({ page, problems, shot }) => {
            await openMarket(page);
            await page.click('[data-fullscreen-button]');
            await page.waitForFunction(() => !!document.fullscreenElement, null, { timeout: 5_000 }).catch(() => {});
            const inFs = await page.evaluate(() => document.fullscreenElement?.getAttribute('data-chart') ?? null);
            if (inFs !== 'watch') problems.push(`B257: fullscreenElement is ${inFs}`);
            await shot('fullscreen');
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5_000 }).catch(() => problems.push('B257: Esc did not leave full screen'));
        },
    },
];

async function main(extra: Check[] = []) {
    mkdirSync(OUT, { recursive: true });
    const mongo = await MongoMemoryServer.create();
    const uri = mongo.getUri('openstock-demo');
    const client = await new MongoClient(uri).connect();
    const db = client.db();
    const { userId } = await seedDemo(db);

    const env: NodeJS.ProcessEnv = { ...process.env, MONGODB_URI: uri, BETTER_AUTH_SECRET: 'e2e-screens-secret-0123456789abcdef0123', BETTER_AUTH_URL: BASE, PORT: String(PORT), NODE_ENV: 'production' };
    for (const k of UNSET) delete env[k];
    const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next');
    const server = spawn(process.execPath, [nextBin, 'start', '-p', String(PORT), '-H', '127.0.0.1'], { env, stdio: 'ignore', detached: true });
    const problems: string[] = [];
    const browser = await chromium.launch();
    const checks = [...CHECKS, ...extra].filter((c) => !ONLY.length || ONLY.includes(c.id));
    try {
        await waitForServer(`${BASE}/sign-in`);
        for (const check of checks) {
            for (const width of check.widths) {
                const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : width < 1000 ? 1180 : 900 }, locale: 'zh-CN', timezoneId: 'Asia/Singapore', deviceScaleFactor: 2 });
                await context.route(() => true, (route) => (new URL(route.request().url()).origin !== BASE ? route.fulfill({ status: 204, body: '' }) : route.continue()));
                const page = await context.newPage();
                const errors: string[] = [];
                page.on('pageerror', (e) => errors.push(String(e)));
                const signIn = await page.request.post(`${BASE}/api/auth/sign-in/email`, { data: { email: DEMO_USER.email, password: DEMO_USER.password }, headers: { origin: BASE } });
                if (!signIn.ok()) throw new Error(`sign-in failed: ${signIn.status()}`);
                // every check starts from the first-visit layout
                await db.collection('user_prefs').updateOne({ userId }, { $unset: { watchLayout: 1 } });
                const shot = async (name: string) => { await page.screenshot({ path: `${OUT}/${name}-${width}.png`, fullPage: true }); console.log(`[batch11] ${OUT}/${name}-${width}.png`); };
                try {
                    await check.run({ page, context, db, userId, width, problems, shot });
                } catch (e) {
                    problems.push(`${check.id}@${width}: ${e instanceof Error ? e.message : e}`);
                }
                for (const e of errors) problems.push(`${check.id}@${width}: page error: ${e}`);
                console.log(`[batch11] ${check.id}@${width} done`);
                await context.close();
            }
        }
    } finally {
        await browser.close();
        try { if (server.pid) process.kill(-server.pid, 'SIGTERM'); } catch { server.kill('SIGTERM'); }
        await client.close();
        await mongo.stop();
    }
    if (problems.length) {
        console.error(`[batch11] ${problems.length} problem(s):\n${problems.join('\n')}`);
        process.exit(1);
    }
    console.log(`[batch11] ${checks.map((c) => c.id).join(', ')} pass`);
}

main().catch((e) => { console.error(e); process.exit(1); });
