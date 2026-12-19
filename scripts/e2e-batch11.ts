// Batch 11 (README §15): the watch page in a real browser, with demo data and no outside service (same setup as
// e2e-batch10.ts).   npm run build && npx tsx scripts/e2e-batch11.ts [outDir]
// Each check is a function below; E2E_ONLY=B257,B262 runs some of them.
// - B257: the full-screen button puts the chart panel in document.fullscreenElement; Esc leaves it
// - B262: ticking every layer sends no /api or Tiingo request (the layout's own save, saveWatchLayout, aside; beta and
//   relative strength, which read their reference symbol once when ticked, are left out)
// - B267: a trend line, a horizontal line and a text note drawn with the mouse are stored; after a reload they are
//   still there and in the same place (a click on the trend line's middle picks it and Delete removes it)
// - R75: the gallery shows three panes and the seasonality card; a pane title opens the single chart.
// - R79: the data window lists every layer on the hovered day; a drag with the measure tool shows the change and
//   stores nothing
// - B292: a stock's "Owners & peers" tab (R77) shows the stored 13F holders and peers; a peer opens its watch view
// - R73 (B284, B286 in a browser; E2E_POWER=1 runs the server on a fake Power key so the index source opens): an index
//   source's grid from seeded holdings and period stats, "ready n / N", → to page 2, a click opens the single chart
// - R80: B303 one caption line, B304 ?, B306 recent in the search box, B307 390 / 820 wide, B308 a link's view
// - GUIDE (only with E2E_ONLY=GUIDE, scripts/guide-screenshots.mjs): the user guide's six watch-page pictures
// - R78 (only with E2E_ONLY=R78 E2E_POWER=1): closing screenshots of each mode at 1280 and fullscreen at 1600, and the decision chart
// - B266: 10 years of daily bars with 6 layers drawn in under 500 ms at 1280 wide (performance.now(), printed)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { MongoClient, type Db } from 'mongodb';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { DEMO_USER, seedDemo } from './seed-demo';
import { symbolStats } from '../lib/chart/grid';

const PORT = Number(process.env.E2E_PORT || 3125);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.argv[2] || 'screens/batch11';
const UNSET = ['FINNHUB_API_KEY', 'FINNHUB_API_KEYS', 'NEXT_PUBLIC_FINNHUB_API_KEY', 'TIINGO_API_KEY', 'ALPHA_VANTAGE_API_KEY', 'NODEMAILER_EMAIL', 'NODEMAILER_PASSWORD', 'GOOGLE_CLIENT_ID', 'GITHUB_CLIENT_ID', 'CRON_SECRET', 'OWNER_EMAIL'];
const ONLY = (process.env.E2E_ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);

type Ctx = { page: Page; context: BrowserContext; db: Db; userId: string; width: number; problems: string[]; shot: (name: string) => Promise<void> };
type Check = { id: string; widths: number[]; height?: number; run: (c: Ctx) => Promise<void> };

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

const setLayout = (db: Db, userId: string, layout: Record<string, unknown>) =>
    db.collection('user_prefs').updateOne({ userId }, { $set: { watchLayout: layout } });
const LAYOUT_BASE = { mode: 'single', stockMode: 'single', range: '1y', interval: 'day', line: 'post', candles: false, symbol: null, compare: [], ratio: false, layers: [], grid: { source: 'star', sort: 'ret', dir: 'desc', size: 3, range: '1y' }, markers: {}, dataWindow: false, magnet: true };

// Ten years of sessions for QQQI (the demo seed has 300); B266 runs last, so the other checks see the seed's bars
async function seedTenYears(db: Db) {
    const dates: string[] = [];
    const day = new Date();
    for (let i = 0; dates.length < 2520; i++) {
        const d = new Date(day.getTime() - (i + 1) * 86_400_000);
        if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) dates.unshift(d.toISOString().slice(0, 10));
    }
    let x = 7;
    let close = 50;
    const now = new Date();
    const bars = dates.map((date) => {
        x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
        const r = x / 2 ** 32 - 0.5;
        const open = close;
        close = Math.max(1, Math.round(open * (1 + r * 0.03 + 0.0004) * 100) / 100);
        return { symbol: 'QQQI', date, open, high: Math.max(open, close) * 1.005, low: Math.min(open, close) * 0.995, close, adjClose: close, divCash: 0, splitFactor: 1, source: 'tiingo', fetchedAt: now };
    });
    await db.collection('market_daily_bars').deleteMany({ symbol: 'QQQI' });
    await db.collection('market_daily_bars').insertMany(bars);
    await db.collection('market_bar_status').updateOne({ symbol: 'QQQI' }, { $set: { lastAttemptAt: now, lastSuccessAt: now, lastError: null, lastErrorAt: null } }, { upsert: true });
}

// R73: example tickers with made-up bars (the screenshots say so), held as IWM's holdings
const GRID_TICKERS = ['NVDA', 'TSLA', 'BA', 'MSFT', 'INTC', 'PFE', 'AMZN', 'AAPL', 'XOM', 'JPM', 'KO', 'DIS', 'NFLX', 'AMD', 'CSCO', 'PEP', 'WMT', 'T', 'CVX', 'MRK', 'NKE', 'ORCL'];
async function seedGrid(db: Db, notReady: number) {
    const now = new Date();
    const dates: string[] = [];
    for (let i = 0; dates.length < 560; i++) {
        const d = new Date(now.getTime() - (i + 1) * 86_400_000);
        if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) dates.unshift(d.toISOString().slice(0, 10));
    }
    const ready = GRID_TICKERS.slice(0, GRID_TICKERS.length - notReady);
    for (const [k, symbol] of ready.entries()) {
        let x = 11 + k * 97;
        let close = 30 + k * 17;
        const drift = ((k * 37) % 11 - 5) / 4000;
        const bars = dates.map((date) => {
            x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
            const r = x / 2 ** 32 - 0.5;
            const open = close;
            close = Math.max(1, Math.round(open * (1 + r * 0.035 + drift) * 100) / 100);
            return { symbol, date, open, high: Math.max(open, close) * 1.008, low: Math.min(open, close) * 0.992, close, adjClose: close, divCash: 0, splitFactor: 1, volume: Math.round(2e6 * (1 + Math.abs(r) * 3)), source: 'tiingo', fetchedAt: now };
        });
        await db.collection('market_daily_bars').deleteMany({ symbol });
        await db.collection('market_daily_bars').insertMany(bars);
        const stats = symbolStats(bars, [0.3])!;
        await db.collection('market_period_stats').updateOne({ symbol }, { $set: { symbol, ...stats, updatedAt: now } }, { upsert: true });
        await db.collection('market_bar_status').updateOne({ symbol }, { $set: { lastAttemptAt: now, lastSuccessAt: now, lastError: null, storedSince: now, origin: 'grid', lastDate: dates[dates.length - 1] } }, { upsert: true });
    }
    await db.collection('etf_holdings').updateOne({ etf: 'IWM' }, { $set: { etf: 'IWM', asOf: dates[dates.length - 1], fetchedAt: now, skipped: 3, holdings: GRID_TICKERS.map((symbol, i) => ({ symbol, weight: Math.round((0.9 - i * 0.03) * 100) / 100 })) } }, { upsert: true });
}

const CHECKS: Check[] = [
    {
        id: 'B292', widths: [1280, 390], run: async ({ page, db, problems, shot }) => {
            const now = new Date();
            const until = new Date(now.getTime() + 7 * 86_400_000);
            const holders = [['VANGUARD GROUP INC', 717942580, 15955898, 2.27, 'increased', '2025-12-31'], ['BLACKROCK', 607119181, -247932, -0.04, 'decreased', '2026-09-30'],
                ['STATE STREET CORP', 300112334, 1200400, 0.4, 'increased', '2026-09-30'], ['FMR LLC', 210554120, -3200100, -1.5, 'decreased', '2026-09-30'],
                ['GEODE CAPITAL MANAGEMENT', 160220981, 2100332, 1.33, 'increased', '2026-09-30'], ['NEW HORIZON ADVISORS', 5000000, 5000000, null, 'new', '2026-09-30']]
                .map(([name, shares, change, changePct, changeType, reported]) => ({ name, shares, change, changePct, changeType, reported }));
            await db.collection('company_relations').deleteMany({ symbol: 'MSFT' });
            await db.collection('company_relations').insertMany([
                { symbol: 'MSFT', kind: 'institutions', data: { totalHolders: 6751, ownershipPct: 86, holdersIncreased: 3260, holdersDecreased: 3087, holders }, error: null, fetchedAt: now, until },
                { symbol: 'MSFT', kind: 'peers', data: ['ORCL', 'NOW', 'CRWD', 'PANW', 'FTNT', 'ZS'], error: null, fetchedAt: now, until },
            ]);
            await page.goto(`${BASE}/stocks/MSFT?view=watch`, { waitUntil: 'networkidle' });
            await page.click('[data-tab-button="ownership"]');
            await page.waitForSelector('[data-ownership="ready"]', { timeout: 15_000 });
            const rows = await page.locator('[data-ownership-institutions] tbody tr').count();
            if (rows !== holders.length) problems.push(`B292: ${rows} holder rows, expected ${holders.length}`);
            await page.locator('[data-tab="ownership"]').scrollIntoViewIfNeeded();
            await shot('r77-ownership');
            await page.click('[data-peer="ORCL"]');
            await page.waitForURL(/\/stocks\/ORCL\?view=watch/, { timeout: 15_000 }).catch(() => problems.push(`B292: peer click went to ${page.url()}`));
        },
    },
    {
        id: 'R73', widths: [1280, 1600, 390], run: async ({ page, db, userId, width, problems, shot }) => {
            await seedGrid(db, 2);
            await setLayout(db, userId, { ...LAYOUT_BASE, mode: 'grid', grid: { source: 'iwm', sort: 'ret', dir: 'desc', size: 3, range: '1y' } });
            await openMarket(page);
            await page.waitForSelector('[data-grid-cell]', { timeout: 20_000 });
            const cells = await page.locator('[data-grid-cell]').count();
            const want = width < 900 ? 4 : 9;
            if (cells !== want) problems.push(`R73@${width}: ${cells} cells, want ${want}`);
            const progress = await page.locator('[data-grid-progress]').textContent().catch(() => null);
            if (!progress?.includes(`已就绪 ${GRID_TICKERS.length - 2} / ${GRID_TICKERS.length}`)) problems.push(`R73: progress "${progress}"`);
            await page.waitForTimeout(800);
            if (width === 1600) {
                await page.click('[data-fullscreen-button]');
                await page.waitForTimeout(1200);
                await page.screenshot({ path: `${OUT}/grid-fullscreen-${width}.png` });
                console.log(`[batch11] ${OUT}/grid-fullscreen-${width}.png`);
                await page.keyboard.press('Escape');
                return;
            }
            await shot('grid-iwm');
            await page.keyboard.press('ArrowRight');
            await page.waitForFunction((w) => document.querySelector('[data-grid-range-shown]')?.textContent?.startsWith(w), width < 900 ? '第 5–8 个' : '第 10–18 个', { timeout: 10_000 })
                .catch(() => problems.push('R73: → did not turn the page'));
            const first = await page.locator('[data-grid-cell]').first().getAttribute('data-grid-cell');
            await page.locator('[data-grid-cell]').first().click();
            await page.waitForSelector('[data-watch-mode="single"]', { timeout: 15_000 }).catch(() => problems.push('R73: a cell click did not open the single chart'));
            const shown = await page.locator('[data-watch-symbol]').textContent();
            if (shown?.trim() !== first) problems.push(`R73: single chart shows ${shown}, clicked ${first}`);
            // Starter: the index rows are greyed out (B286) — the menu on this server's plan
            if (width === 1280) {
                await setLayout(db, userId, { ...LAYOUT_BASE, mode: 'grid', grid: { source: 'star', sort: 'symbol', dir: 'asc', size: 3, range: '1y' } });
                await openMarket(page);
                await page.waitForSelector('[data-grid]', { timeout: 20_000 });
                await page.click('[data-source-button]');
                await page.waitForSelector('[data-source-menu]');
                await page.waitForTimeout(400);
                await shot('grid-source-menu');
            }
        },
    },
    {
        id: 'B257', widths: [1280], run: async ({ page, problems, shot }) => {
            await openMarket(page);
            await page.click('[data-fullscreen-button]');
            await page.waitForFunction(() => !!document.fullscreenElement, null, { timeout: 5_000 }).catch(() => {});
            const inFs = await page.evaluate(() => document.fullscreenElement?.getAttribute('data-chart') ?? null);
            if (inFs !== 'watch') problems.push(`B257: fullscreenElement is ${inFs}`);
            await shot('fullscreen');
            // Review of batch 11: a popover opened in full screen is drawn inside the panel (the browser shows nothing else)
            await page.click('[data-mode-button]');
            const menuInside = await page.waitForFunction(() => {
                const m = document.querySelector('[data-mode-menu]');
                return !!m && !!document.fullscreenElement?.contains(m) && (m as HTMLElement).getBoundingClientRect().height > 0;
            }, null, { timeout: 5_000 }).then(() => true, () => false);
            if (!menuInside) problems.push('B257: the mode menu did not open inside the full-screen panel');
            await shot('fullscreen-mode-menu');
            await page.keyboard.press('Escape');
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5_000 }).catch(() => problems.push('B257: Esc did not leave full screen'));
        },
    },
    {
        id: 'B262', widths: [1280], run: async ({ page, db, userId, problems, shot }) => {
            await setLayout(db, userId, LAYOUT_BASE);
            await openMarket(page);
            const seen: string[] = [];
            page.on('request', (r) => {
                const u = r.url();
                if (!u.includes('/api') && !u.includes('tiingo')) return;
                const body = r.postData() ?? '';
                if (u.endsWith('/api/background') && body.includes('"saveWatchLayout"')) return;
                seen.push(`${r.method()} ${u} ${body.slice(0, 60)}`);
            });
            await page.click('[data-layers-button]');
            const kinds = await page.$$eval('[data-layer-toggle]:not([disabled])', (els) => els.map((e) => (e as HTMLElement).dataset.layerToggle!));
            for (const k of kinds) {
                if (k === 'beta' || k === 'rs') continue;
                await page.click(`[data-layer-toggle="${k}"]`);
            }
            await page.waitForTimeout(1_500);
            const on = await page.$$eval('[data-layer-toggle]:checked', (els) => els.length);
            console.log(`[batch11] B262: ${on} layers ticked (${kinds.length} could be), ${seen.length} new requests`);
            if (on < 8) problems.push(`B262: only ${on} layers ticked`);
            if (seen.length) problems.push(`B262: new requests: ${seen.join(' | ')}`);
            await shot('layers-menu');
            await page.keyboard.press('Escape');
            await shot('layers-all');
        },
    },
    {
        id: 'B267', widths: [1280], run: async ({ page, db, userId, problems, shot }) => {
            await setLayout(db, userId, { ...LAYOUT_BASE, symbol: 'QQQI', magnet: false });
            await db.collection('watch_drawings').deleteMany({ userId });
            await openMarket(page);
            const box = await page.locator('[data-draw-tool]').boundingBox();
            if (!box) throw new Error('no chart');
            const at = (fx: number, fy: number) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
            const tap = async (p: { x: number; y: number }) => { await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.up(); };
            await page.click('[data-tool="trend"]');
            await tap(at(0.2, 0.7));
            await page.mouse.move(at(0.5, 0.45).x, at(0.5, 0.45).y, { steps: 5 });
            await tap(at(0.6, 0.3));
            await page.click('[data-tool="hline"]');
            await tap(at(0.5, 0.15));
            await page.click('[data-tool="text"]');
            await tap(at(0.3, 0.85));
            await page.fill('[data-note-form] input', 'e2e 备注');
            await page.keyboard.press('Enter');
            await page.waitForTimeout(1_500);
            const before = await db.collection('watch_drawings').find({ userId }, { projection: { _id: 0, kind: 1, points: 1, text: 1 } }).sort({ kind: 1 }).toArray();
            if (before.length !== 3) problems.push(`B267: ${before.length} drawings stored, expected 3`);
            const notes = await db.collection('behavior_events').countDocuments({ userId, type: 'watch_note' });
            if (notes !== 1) problems.push(`B267: ${notes} watch_note events`);
            await shot('drawings');
            await page.reload({ waitUntil: 'networkidle' });
            await page.waitForSelector('[data-draw-tool]');
            await page.waitForTimeout(500);
            const after = await db.collection('watch_drawings').find({ userId }, { projection: { _id: 0, kind: 1, points: 1, text: 1 } }).sort({ kind: 1 }).toArray();
            if (JSON.stringify(after) !== JSON.stringify(before)) problems.push('B267: drawings changed on reload');
            // the trend line is drawn where it was: a click on its middle picks it, Delete removes it
            const box2 = (await page.locator('[data-draw-tool]').boundingBox())!;
            const mid = { x: box2.x + box2.width * 0.4, y: box2.y + box2.height * ((0.7 + 0.3) / 2) };
            const trendDoc = before.find((d) => d.kind === 'trend');
            if (trendDoc) {
                // the middle in pixels, from the stored end points (the magnet may have moved them a little)
                await tap(mid);
                await page.keyboard.press('Delete');
                await page.waitForTimeout(1_000);
                const left = await db.collection('watch_drawings').countDocuments({ userId, kind: 'trend' });
                if (left !== 0) problems.push('B267: the trend line was not under its old middle after the reload');
            }
            await shot('drawings-reloaded');
        },
    },
    {
        id: 'R79', widths: [1280], run: async ({ page, db, userId, problems, shot }) => {
            await setLayout(db, userId, { ...LAYOUT_BASE, symbol: 'QQQI', dataWindow: true, markers: { high52: true }, layers: [{ uid: 'sma-1', kind: 'sma', params: { n: 50 } }, { uid: 'rsi-1', kind: 'rsi', params: { n: 14 } }] });
            await db.collection('watch_drawings').deleteMany({ userId });
            await openMarket(page);
            const box = (await page.locator('[data-draw-tool]').boundingBox())!;
            await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3);
            await page.waitForTimeout(300);
            const rsi = await page.locator('[data-dw-value="rsi-1:rsi"]').textContent();
            if (!rsi || rsi === '—') problems.push(`R79: data window RSI is ${rsi}`);
            await page.keyboard.press('m');
            await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.6);
            await page.mouse.down();
            await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.35, { steps: 6 });
            await page.mouse.up();
            const m = await page.locator('[data-measure-change]').textContent().catch(() => null);
            if (!m || !m.includes('%')) problems.push(`R79: measure shows ${m}`);
            const stored = await db.collection('watch_drawings').countDocuments({ userId });
            if (stored) problems.push(`R79: the measure stored ${stored} drawings`);
            await shot('tools');
        },
    },
    {
        id: 'R75', widths: [1280, 390], run: async ({ page, db, userId, problems, shot }) => {
            await setLayout(db, userId, { ...LAYOUT_BASE, mode: 'gallery', symbol: 'QQQI', layers: [{ uid: 'sma-1', kind: 'sma', params: { n: 50 } }] });
            await openMarket(page);
            await page.locator('[data-gallery-pane="mAll"] canvas').first().waitFor({ timeout: 15000 });
            const panes = await page.locator('[data-gallery-pane]').count();
            if (panes !== 3) problems.push(`R75: ${panes} gallery panes`);
            if (!(await page.locator('[data-seasonality]').count())) problems.push('R75: no seasonality card');
            await shot('gallery');
            await page.locator('[data-gallery-open="w5y"]').click();
            await page.locator('[data-chart="watch"][data-watch-mode="single"]').waitFor({ timeout: 5000 }).catch(() => problems.push('R75: a pane title did not open the single chart'));
        },
    },
    {
        // R80 in a browser: B303 one line under the chart, B306 the recent list in the search box, B308 a link's view
        // (not saved; the address follows the view), B307 at 390 and 820 wide: no sideways scroll, the layers sheet
        // and the drawing button work
        id: 'R80', widths: [1280, 820, 390], run: async ({ page, db, userId, width, problems, shot }) => {
            await setLayout(db, userId, { ...LAYOUT_BASE, symbol: 'QQQI' });
            if (width === 1280) {
                await openMarket(page, '?s=QQQ&mode=grid&range=10y');
                const mode = await page.locator('[data-chart="watch"]').getAttribute('data-watch-mode');
                if (mode !== 'grid') problems.push(`B308: the link opened ${mode}, not the grid`);
                const grid = await page.locator('[data-grid-range]').first().evaluateAll(els => els[0]?.getAttribute('data-grid-range'));
                const pressed = await page.locator('[aria-pressed="true"]', { hasText: '10 年' }).count();
                if (grid !== '10y' && !pressed) problems.push(`B308: grid range ${grid}`);
                await page.waitForTimeout(900);
                const stored = (await db.collection('user_prefs').findOne({ userId }))?.watchLayout as { mode?: string } | undefined;
                if (stored?.mode !== 'single') problems.push(`B308: opening a link changed the stored mode to ${stored?.mode}`);
                await page.keyboard.press('2');
                await page.waitForTimeout(300);
                if (!page.url().includes('mode=compare')) problems.push(`B308: the address did not follow the mode: ${page.url()}`);
                await openMarket(page);
                if (await page.locator('[data-recent]').count()) problems.push('B306: the recently viewed row is still on the page');
                await page.click('[data-market-search-input]');
                const menu = await page.locator('[data-market-search-menu]').getAttribute('data-market-search-menu').catch(() => null);
                if (menu !== 'recent') problems.push(`B306: focused empty search shows ${menu}`);
                await page.keyboard.press('Escape');
                await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
                const captions = await page.locator('[data-caption]').count();
                if (captions !== 1) problems.push(`B303: ${captions} caption lines`);
                await page.keyboard.press('?');
                if (!(await page.locator('[data-shortcuts-sheet]').count())) problems.push('B304: ? did not open the shortcut list');
                await shot('r80-shortcuts');
                await page.keyboard.press('Escape');
                // B302: the guide shows its watch-page pictures, each captioned as demo data
                await page.goto(`${BASE}/guide#watch-layers`, { waitUntil: 'networkidle' });
                // A deep link starts below the Overview. Bring each lazy picture into
                // view and check actual decoding, including images above the anchor.
                for (const img of await page.locator('[data-guide-img] img').all()) {
                    await img.scrollIntoViewIfNeeded();
                    await img.evaluate(node => (node as HTMLImageElement).decode());
                }
                const imgs = await page.$$eval('[data-guide-img] img', (els) => els.map((e) => ({ ok: (e as HTMLImageElement).complete && (e as HTMLImageElement).naturalWidth > 0, alt: e.getAttribute('alt') ?? '' })));
                if (imgs.length < 6) problems.push(`B302: ${imgs.length} pictures in the guide`);
                for (const i of imgs) if (!i.ok || !i.alt.includes('示例数据')) problems.push(`B302: picture "${i.alt}" ${i.ok ? '' : 'did not load'}`);
                return;
            }
            await openMarket(page);
            const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            if (over > 1) problems.push(`B307@${width}: ${over}px sideways scroll`);
            await page.click('[data-layers-button]');
            await page.waitForSelector('[data-layers-menu][data-sheet]', { timeout: 5_000 }).catch(() => problems.push(`B307@${width}: the layers sheet did not open`));
            await page.locator('[data-layers-menu] [data-layer-toggle="sma"]').first().check().catch(() => problems.push(`B307@${width}: could not tick SMA`));
            await shot('r80-layers-sheet');
            await page.keyboard.press('Escape');
            await page.waitForTimeout(300);
            await page.click('[data-draw-toggle]').catch(() => problems.push(`B307@${width}: no drawing button`));
            if (!(await page.locator('[data-draw-toolbar] [data-tool="trend"]').count())) problems.push(`B307@${width}: the drawing button did not show the tools`);
            await shot('r80-narrow');
        },
    },
    {
        // R80 (B302): the user guide's six watch-page pictures, demo data, 1280 wide at 2×, WebP ≤ 300 KB, into
        // public/guide/ (GUIDE_OUT). Only with E2E_ONLY=GUIDE (scripts/guide-screenshots.mjs).
        id: 'GUIDE', widths: [1280], height: 1500, run: async ({ page, db, userId, problems }) => {
            const out = process.env.GUIDE_OUT || 'public/guide';
            mkdirSync(out, { recursive: true });
            const sharp = (await import('sharp')).default;
            const save = async (name: string, png: Buffer) => {
                let q = 82;
                let webp = await sharp(png).webp({ quality: q }).toBuffer();
                while (webp.length > 300 * 1024 && q > 40) { q -= 10; webp = await sharp(png).webp({ quality: q }).toBuffer(); }
                if (webp.length > 300 * 1024) problems.push(`GUIDE: ${name} is ${Math.round(webp.length / 1024)} KB`);
                writeFileSync(`${out}/${name}.webp`, webp);
                console.log(`[batch11] ${out}/${name}.webp ${Math.round(webp.length / 1024)} KB`);
            };
            const panel = () => page.locator('[data-chart="watch"]');
            const six = [
                { uid: 'sma-1', kind: 'sma', params: { n: 50 } }, { uid: 'bollinger-1', kind: 'bollinger', params: { n: 20, k: 2 } }, { uid: 'range52-1', kind: 'range52', params: { n: 252 } },
                { uid: 'drawdown-1', kind: 'drawdown', params: {} }, { uid: 'rsi-1', kind: 'rsi', params: { n: 14 } }, { uid: 'macd-1', kind: 'macd', params: { fast: 12, slow: 26, signal: 9 } },
            ];
            const bars = await db.collection('market_daily_bars').find({ symbol: 'QQQI' }, { projection: { date: 1, close: 1 } }).sort({ date: 1 }).toArray();
            const at = (i: number) => bars[Math.max(0, Math.min(bars.length - 1, i))];
            await db.collection('watch_drawings').deleteMany({ userId });
            await db.collection('watch_drawings').insertMany([
                { userId, drawingId: 'dguide1', symbol: 'QQQI', kind: 'trend', basis: 'post', points: [{ time: at(40).date, price: at(40).close }, { time: at(220).date, price: at(220).close }] },
                { userId, drawingId: 'dguide2', symbol: 'QQQI', kind: 'text', basis: 'post', points: [{ time: at(150).date, price: at(150).close * 1.05 }], text: '示例备注' },
            ]);
            await setLayout(db, userId, { ...LAYOUT_BASE, symbol: 'QQQI', layers: six });
            await openMarket(page);
            await page.waitForSelector('[data-pane-label="macd"]', { timeout: 15_000 });
            await page.waitForTimeout(600);
            await save('watch-single', await panel().screenshot());
            await page.click('[data-layers-button]');
            await page.waitForSelector('[data-layers-menu]');
            await page.waitForTimeout(400);
            await save('watch-layers', await page.screenshot());
            await page.keyboard.press('Escape');
            await page.setViewportSize({ width: 1280, height: 800 });
            await page.click('[data-fullscreen-button]');
            await page.waitForTimeout(1_200);
            await save('watch-fullscreen', await page.screenshot());
            await page.keyboard.press('Escape');
            await page.setViewportSize({ width: 1280, height: 1500 });
            await setLayout(db, userId, { ...LAYOUT_BASE, mode: 'compare', compare: ['QQQI', 'QQQ'], ratio: true });
            await openMarket(page);
            await page.waitForSelector('[data-ratio-title]', { timeout: 15_000 }).catch(() => problems.push('GUIDE: no ratio chart'));
            await page.waitForTimeout(500);
            await save('watch-compare', await panel().screenshot());
            await seedGrid(db, 2);
            await setLayout(db, userId, { ...LAYOUT_BASE, mode: 'grid', grid: { source: 'iwm', sort: 'ret', dir: 'desc', size: 3, range: '1y' } });
            await openMarket(page);
            await page.waitForSelector('[data-grid-cell]', { timeout: 20_000 }).catch(() => problems.push('GUIDE: no grid cells (run with E2E_POWER=1)'));
            await page.waitForTimeout(1_000);
            await save('watch-grid', await panel().screenshot());
            await setLayout(db, userId, { ...LAYOUT_BASE, mode: 'gallery', symbol: 'QQQI', layers: [six[0]] });
            await openMarket(page);
            await page.locator('[data-gallery-pane="mAll"] canvas').first().waitFor({ timeout: 15_000 });
            await page.waitForTimeout(600);
            await save('watch-gallery', await panel().screenshot());
        },
    },
    {
        // R78: the batch's closing screenshots (only with E2E_ONLY=R78 and E2E_POWER=1): at 1280 the panel of each
        // mode, at 1600 the same in fullscreen; plus the stock page's decision chart, which this batch must not change.
        id: 'R78', widths: [1280, 1600], height: 1000, run: async ({ page, db, userId, width, problems, shot }) => {
            const full = width >= 1600;
            const panelShot = async (name: string) => {
                if (full) {
                    await page.click('[data-fullscreen-button]');
                    await page.waitForTimeout(1_200);
                    await shot(`r78-${name}-fullscreen`);
                    await page.keyboard.press('Escape');
                } else {
                    await page.locator('[data-chart="watch"]').screenshot({ path: `${OUT}/r78-${name}-${width}.png` });
                    console.log(`[batch11] ${OUT}/r78-${name}-${width}.png`);
                }
            };
            await seedTenYears(db);
            const six = [
                { uid: 'sma-1', kind: 'sma', params: { n: 50 } }, { uid: 'bollinger-1', kind: 'bollinger', params: { n: 20, k: 2 } }, { uid: 'range52-1', kind: 'range52', params: { n: 252 } },
                { uid: 'drawdown-1', kind: 'drawdown', params: {} }, { uid: 'rsi-1', kind: 'rsi', params: { n: 14 } }, { uid: 'macd-1', kind: 'macd', params: { fast: 12, slow: 26, signal: 9 } },
            ];
            const bars = await db.collection('market_daily_bars').find({ symbol: 'QQQI' }, { projection: { date: 1, close: 1 } }).sort({ date: -1 }).limit(260).toArray();
            bars.reverse();
            const at = (i: number) => bars[Math.max(0, Math.min(bars.length - 1, i))];
            await db.collection('watch_drawings').deleteMany({ userId });
            await db.collection('watch_drawings').insertMany([
                { userId, drawingId: 'dr78a', symbol: 'QQQI', kind: 'trend', basis: 'post', points: [{ time: at(20).date, price: at(20).close }, { time: at(220).date, price: at(220).close }] },
                { userId, drawingId: 'dr78b', symbol: 'QQQI', kind: 'hline', basis: 'post', points: [{ time: at(100).date, price: at(100).close }] },
                { userId, drawingId: 'dr78c', symbol: 'QQQI', kind: 'text', basis: 'post', points: [{ time: at(150).date, price: at(150).close * 1.04 }], text: '示例备注' },
            ]);
            await setLayout(db, userId, { ...LAYOUT_BASE, symbol: 'QQQI', range: '1y', layers: six });
            await openMarket(page);
            await page.waitForSelector('[data-pane-label="macd"]', { timeout: 15_000 }).catch(() => problems.push(`R78@${width}: single has no MACD pane`));
            await page.waitForTimeout(600);
            await panelShot('single');
            await setLayout(db, userId, { ...LAYOUT_BASE, mode: 'compare', compare: ['QQQI', 'QQQ'], ratio: true });
            await openMarket(page);
            await page.waitForSelector('[data-ratio-title]', { timeout: 15_000 }).catch(() => problems.push(`R78@${width}: no ratio chart`));
            await page.waitForTimeout(500);
            await panelShot('compare-ratio');
            await seedGrid(db, 2);
            await setLayout(db, userId, { ...LAYOUT_BASE, mode: 'grid', grid: { source: 'iwm', sort: 'ret', dir: 'desc', size: 3, range: '1y' } });
            await openMarket(page);
            await page.waitForSelector('[data-grid-cell]', { timeout: 20_000 }).catch(() => problems.push(`R78@${width}: no grid cells (E2E_POWER=1)`));
            await page.waitForTimeout(1_000);
            await panelShot('grid-russell2000');
            await setLayout(db, userId, { ...LAYOUT_BASE, mode: 'gallery', symbol: 'QQQI', layers: [six[0]] });
            await openMarket(page);
            await page.locator('[data-gallery-pane="mAll"] canvas').first().waitFor({ timeout: 15_000 }).catch(() => problems.push(`R78@${width}: no gallery`));
            await page.waitForTimeout(600);
            await panelShot('gallery');
            if (!full) {
                await page.goto(`${BASE}/stocks/QQQI`, { waitUntil: 'networkidle' });
                const decision = page.locator('[data-chart="decision"]');
                await decision.waitFor({ timeout: 20_000 }).catch(() => problems.push('R78: no decision chart'));
                await page.waitForTimeout(600);
                await decision.screenshot({ path: `${OUT}/r78-decision-${width}.png` });
                console.log(`[batch11] ${OUT}/r78-decision-${width}.png`);
            }
        },
    },
    {
        id: 'B266', widths: [1280], run: async ({ page, db, userId, problems, shot }) => {
            await seedTenYears(db);
            const layers = [
                { uid: 'sma-1', kind: 'sma', params: { n: 50 } }, { uid: 'sma-2', kind: 'sma', params: { n: 200 } }, { uid: 'bollinger-1', kind: 'bollinger', params: { n: 20, k: 2 } },
                { uid: 'drawdown-1', kind: 'drawdown', params: {} }, { uid: 'rsi-1', kind: 'rsi', params: { n: 14 } }, { uid: 'macd-1', kind: 'macd', params: { fast: 12, slow: 26, signal: 9 } },
            ];
            await setLayout(db, userId, { ...LAYOUT_BASE, symbol: 'QQQI', range: '10y', interval: 'week', layers });
            await openMarket(page);
            await page.waitForSelector('[data-pane-label="macd"]', { timeout: 15_000 });
            const sessions = await db.collection('market_daily_bars').countDocuments({ symbol: 'QQQI' });
            if (sessions < 2500) problems.push(`B266: only ${sessions} sessions`);
            // Ten years shown weekly, then a click on "日" (daily): from the click to the frame after the chart and its
            // three panes are drawn again with 2,500 daily points
            const runs: { to: string; ms: number }[] = [];
            for (const to of ['day', 'week', 'day', 'week', 'day']) {
                const ms = await page.evaluate(async (label) => {
                    const btn = [...document.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find((x) => x.textContent?.trim() === label);
                    if (!btn) return -1;
                    const t0 = performance.now();
                    btn.click();
                    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                    return performance.now() - t0;
                }, to === 'day' ? '日' : '周');
                runs.push({ to, ms });
            }
            const tenY = runs.filter((r) => r.to === 'day').map((r) => r.ms);
            const worst = Math.max(...tenY);
            console.log(`[batch11] B266: 10y daily + 6 layers, render ${tenY.map((x) => x.toFixed(0)).join(' / ')} ms (weekly: ${runs.filter((r) => r.to === 'week').map((r) => r.ms.toFixed(0)).join(' / ')} ms)`);
            if (runs.some((r) => r.ms < 0)) problems.push('B266: range buttons not found');
            if (worst >= 500) problems.push(`B266: ${worst.toFixed(0)} ms ≥ 500 ms`);
            await shot('layers-10y');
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
    // R73: a made-up Power key (no request reaches Tiingo from the e2e browser's server here) so the index sources open
    if (process.env.E2E_POWER === '1') Object.assign(env, { TIINGO_API_KEY: 'e2e-not-a-real-key', TIINGO_PLAN: 'power' });
    const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next');
    const server = spawn(process.execPath, [nextBin, 'start', '-p', String(PORT), '-H', '127.0.0.1'], { env, stdio: 'ignore', detached: true });
    const problems: string[] = [];
    const browser = await chromium.launch();
    const checks = [...CHECKS, ...extra].filter((c) => (!ONLY.length && c.id !== 'GUIDE' && c.id !== 'R78') || ONLY.includes(c.id));
    try {
        await waitForServer(`${BASE}/sign-in`);
        // One real demo login per suite. Each browser context gets a clean copy of its cookies.
        const auth = await browser.newContext();
        const signIn = await auth.request.post(`${BASE}/api/auth/sign-in/email`, { data: { email: DEMO_USER.email, password: DEMO_USER.password }, headers: { origin: BASE } });
        if (!signIn.ok()) throw new Error(`sign-in failed: ${signIn.status()}`);
        const storageState = await auth.storageState();
        await auth.close();
        for (const check of checks) {
            for (const width of check.widths) {
                const context = await browser.newContext({ storageState, viewport: { width, height: check.height ?? (width < 600 ? 844 : width < 1000 ? 1180 : 900) }, locale: 'zh-CN', timezoneId: 'Asia/Singapore', deviceScaleFactor: 2 });
                await context.route(() => true, (route) => (new URL(route.request().url()).origin !== BASE ? route.fulfill({ status: 204, body: '' }) : route.continue()));
                const page = await context.newPage();
                const errors: string[] = [];
                page.on('pageerror', (e) => errors.push(String(e)));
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
