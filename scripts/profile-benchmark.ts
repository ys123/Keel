// Build this checkout first. Optionally pass an already built pre-split checkout to compare with.
// npx tsx scripts/profile-benchmark.ts [baseline-directory]
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { MongoClient } from 'mongodb';
import { PROFILE_TABS, type ProfileTab } from '../lib/profile-tabs';
import { DEMO_USER, seedDemo } from './seed-demo';

const sections: Record<ProfileTab, string> = {
    plan: 'policy', portfolio: 'portfolio', broker: 'broker-connection', entry: 'manual-entry',
    data: 'api-keys', prefs: 'focus-mode', security: 'sign-in-methods',
};
const rounds = 20;
type Sample = { ms: number; bytes: number };
const port = Number(process.env.E2E_PORT || 36187);

async function main() {
    const mongo = await MongoMemoryServer.create();
    const uri = mongo.getUri('profile-benchmark');
    const servers: ChildProcess[] = [];
    const client = new MongoClient(uri);
    try {
        await client.connect();
        await seedDemo(client.db());
        await client.close();
        const builds = [{ name: 'candidate', root: process.cwd(), port }];
        if (process.argv[2]) builds.push({ name: 'baseline', root: resolve(process.argv[2]), port: port + 1 });
        const apps = await Promise.all(builds.map(async ({ name, root, port }) => {
            const base = `http://127.0.0.1:${port}`;
            const secret = randomBytes(32).toString('hex');
            // Use loopback, an ephemeral demo DB and an explicit environment without real integrations.
            const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
                PORT: String(port), MONGODB_URI: uri, BETTER_AUTH_SECRET: secret, BETTER_AUTH_URL: base };
            const bin = createRequire(resolve(root, 'package.json')).resolve('next/dist/bin/next');
            const server = spawn(process.execPath, [bin, 'start', '-p', String(port), '-H', '127.0.0.1'], { env, cwd: root, stdio: process.env.E2E_DIAG ? 'inherit' : 'ignore' });
            servers.push(server);
            for (let tries = 0; ; tries++) {
                if (server.exitCode !== null || tries >= 120) throw Error(`${name} did not start`);
                const res = await fetch(base + '/sign-in', { redirect: 'manual' }).catch(() => null);
                if (res?.ok) { await res.text(); break; }
                await sleep(500);
            }
            const tabs = PROFILE_TABS.filter(t => name === 'candidate' || t !== 'entry');
            for (const tab of tabs) {
                const r = await fetch(`${base}/profile?tab=${tab}`, { redirect: 'manual' });
                const body = await r.text();
                if (r.status < 300 || r.status >= 400 || new URL(r.headers.get('location') || '/', base).pathname !== '/sign-in'
                    || body.includes(DEMO_USER.email) || body.includes(`id="${sections[tab]}"`)) throw Error(`${name} ${tab} anonymous access: ${r.status}`);
            }
            console.log(`${name}: ${tabs.length} anonymous requests redirected to sign-in`);
            const auth = await fetch(base + '/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json', origin: base },
                body: JSON.stringify({ email: DEMO_USER.email, password: DEMO_USER.password }) });
            if (!auth.ok) throw Error(`Demo sign-in failed: ${auth.status}`);
            const cookie = auth.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
            await auth.text();
            const request = async (tab: ProfileTab) => {
                const start = performance.now();
                const res = await fetch(`${base}/profile?tab=${tab}`, { headers: { cookie, 'accept-language': 'zh-CN' }, redirect: 'manual' });
                const html = await res.text();
                const ms = performance.now() - start;
                const section = tab === 'broker' && name === 'candidate' ? 'broker-list' : sections[tab];
                if (!res.ok || !html.includes(`id="${section}"`) || html.includes(secret) || html.includes(DEMO_USER.password))
                    throw Error(`Unexpected response for ${name} ${tab} (${res.status})`);
                if (tab === 'broker' && name === 'candidate' && html.includes('id="manual-entry"')) throw Error('Unexpected broker form');
                if (tab === 'entry' && (html.includes('id="broker-connection"') || html.includes('id="broker-list"'))) throw Error('Unexpected broker section on entry');
                return { ms, bytes: Buffer.byteLength(html) };
            };
            return { name, tabs, request };
        }));

        const results = new Map<string, Sample[]>();
        // Warm twice. Alternate which build is measured first to reduce order bias.
        for (let round = -2; round < rounds; round++) {
            for (const tab of PROFILE_TABS) {
                for (const app of round % 2 ? [...apps].reverse() : apps) {
                    if (!app.tabs.includes(tab)) continue;
                    const sample = await app.request(tab);
                    if (round < 0) continue;
                    const key = app.name + '/' + tab;
                    const rows = results.get(key) ?? [];
                    rows.push(sample);
                    results.set(key, rows);
                }
            }
        }
        console.log(`Loopback, full SSR response, ${rounds} warm samples per route. Bytes are uncompressed.`);
        const stats = (rows: Sample[]) => {
            const times = rows.map(s => s.ms).sort((a, b) => a - b);
            return { n: rows.length, p50_ms: times[Math.ceil(times.length * 0.50) - 1].toFixed(1),
                p95_ms: times[Math.ceil(times.length * 0.95) - 1].toFixed(1), bytes: Math.round(rows.reduce((n, s) => n + s.bytes, 0) / rows.length) };
        };
        for (const app of apps) {
            const common = app.tabs.filter(t => t !== 'entry').flatMap(t => results.get(app.name + '/' + t)!);
            console.log(app.name, 'common routes', stats(common));
        }
        console.table(Object.fromEntries([...results].map(([key, rows]) => [key, stats(rows)])));
    } finally {
        for (const server of servers) server.kill('SIGTERM');
        await client.close();
        await mongo.stop();
    }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
