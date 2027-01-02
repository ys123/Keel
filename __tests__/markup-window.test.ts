// R55: the markup window backtest (B192–B194), the protocol version (B195) and one window everywhere (B196).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    backtestWindows, capOf as capOfMjs, chooseWindow, dayResult, FALLBACK_WINDOW, FILL_RATE_FLOOR, markupFromGaps as markupMjs,
    parseSemicolonCsv, WINDOWS,
    parseArgs,
} from '@/lib/review/markup-window-check.mjs';
import {
    capOf, gapsFromBars, markupFromGaps, markupWindowOn, MARKUP_HISTORY_DAYS, MARKUP_WINDOW, MARKUP_WINDOW_BEFORE, MARKUP_WINDOW_SINCE,
    stockMarkup, STOCK_MARKUP_MAX, STOCK_MARKUP_MIN,
} from '@/lib/order-calc';
import { PROTOCOL, PROTOCOL_VERSION } from '@/lib/review/protocol';
import { cycleMarkupWindow, cycleTotalsByWindow, type CycleRow } from '@/lib/review/cycle';
import { referenceFromBars } from '@/lib/market/reference';
import { assessFreshness } from '@/lib/market/freshness';
import { predictWeek } from '@/lib/shadow/simulate';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
type Bar = { date: string; open: number; high: number; low: number; close: number };
const qqq: Bar[] = parseSemicolonCsv(read('__tests__/fixtures/QQQ.csv'));

// The textbook version, written out again for the hand check: sort the newest w gaps before t, take index floor(0.95(N−1))
function handMarkup(bars: Bar[], t: number, w: number): number {
    const gaps: number[] = [];
    for (let i = t - 1; i >= 1 && gaps.length < w; i--) gaps.push(bars[i].open / bars[i - 1].close - 1);
    if (gaps.length < 20) return 0.005;
    gaps.sort((a, b) => a - b);
    const pct = Math.ceil(gaps[Math.floor(0.95 * (gaps.length - 1))] * 1000 - 1e-9) / 10;
    return Math.round(Math.min(1.5, Math.max(0.3, pct)) * 10) / 1000;
}

describe('backtest (B192, B193)', () => {
    it('reads the handoff CSV oldest first', () => {
        expect(qqq.length).toBe(2600);
        expect(qqq[0].date).toBe('2016-08-02');
        expect(qqq.at(-1)).toMatchObject({ date: '2026-12-03', open: 663.53003, low: 663.41998 });
    });

    it('B192: markup_t uses only bars before t (changing t and everything after it changes nothing)', () => {
        for (const t of [100, 900, 2400]) {
            for (const w of WINDOWS) {
                const before = dayResult(qqq, t, w);
                const changed = qqq.map((b, i) => (i >= t ? { ...b, open: b.open * 1.3, close: b.close * 0.7, low: b.low * 0.5, high: b.high * 2 } : b));
                const after = dayResult(changed, t, w);
                expect([after.markup, after.L, after.P]).toEqual([before.markup, before.L, before.P]);
            }
        }
        // and the scored rows of earlier days do not move when later days change
        const cut = 1500;
        const head = backtestWindows(qqq.slice(0, cut));
        const tail = backtestWindows(qqq.map((b, i) => (i >= cut ? { ...b, open: b.open * 2 } : b)).slice(0, cut));
        expect(tail).toEqual(head);
    });

    it('B193: three days by hand, for every window', () => {
        for (const date of ['2020-03-16', '2022-06-13', '2026-12-03']) {
            const t = qqq.findIndex((b) => b.date === date);
            expect(t).toBeGreaterThan(60);
            for (const w of WINDOWS) {
                const r = dayResult(qqq, t, w);
                const P = Math.round(qqq[t - 1].close * 100);
                const mk = handMarkup(qqq, t, w);
                const L = Math.floor(P * (1 + mk) + 1e-6);
                const open = Math.round(qqq[t].open * 100);
                const filled = qqq[t].low * 100 <= L; // C-22: unrounded low
                const fill = filled ? (qqq[t].open * 100 <= L ? open : L) : null;
                expect(r).toMatchObject({ P, markup: mk, L, open, filled, fill });
                if (fill !== null) expect(r.overpayPct).toBeCloseTo(((fill - open) / open) * 100, 10);
            }
        }
    });

    it('B193: four rows with fill rate, average against the open and stability; the script prints them', () => {
        const rows = backtestWindows(qqq, { from: '2016-12-03' });
        expect(rows.map((r) => r.window)).toEqual([60, 120, 250, 500]);
        for (const r of rows) {
            expect(r.days).toBe(rows[0].days); // the same days for every window
            expect(r.fillRate).toBeGreaterThan(0.9);
            expect(r.avgOverpayPct).toBeLessThanOrEqual(0); // a limit never pays more than the open
            expect(r.stabilityPp).toBeGreaterThan(0);
        }
        // a longer window moves less from week to week
        expect(rows[3].stabilityPp!).toBeLessThan(rows[0].stabilityPp!);
        const out = execFileSync(process.execPath, ['scripts/markup-window-check.mjs', 'QQQ', '--csv', '__tests__/fixtures/QQQ.csv'], { encoding: 'utf8', env: { ...process.env, MONGODB_URI: '' } });
        expect(out.match(/^\| (60|120|250|500) \|/gm)).toHaveLength(4);
        expect(out).toContain(`Choice: ${chooseWindow(rows)}`);
    });

    it('reads every symbol argument (the first one used to be dropped without --csv)', () => {
        expect(parseArgs(['QQQI', 'QQQ'])).toEqual({ symbols: ['QQQI', 'QQQ'], csv: null, ok: true });
        expect(parseArgs(['qqqi'])).toEqual({ symbols: ['QQQI'], csv: null, ok: true });
        expect(parseArgs(['QQQ', '--csv', 'f.csv'])).toEqual({ symbols: ['QQQ'], csv: 'f.csv', ok: true });
        expect(parseArgs(['--csv', 'f.csv', 'QQQ'])).toEqual({ symbols: ['QQQ'], csv: 'f.csv', ok: true });
        expect(parseArgs([]).ok).toBe(false);
        expect(parseArgs(['QQQ', '--csv']).ok).toBe(false);
        expect(parseArgs(['$$$']).ok).toBe(false);
        // one symbol and no database: past the usage check to the missing MONGODB_URI
        let err = '';
        try {
            execFileSync(process.execPath, ['scripts/markup-window-check.mjs', 'QQQI'], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, MONGODB_URI: '' } });
        } catch (e) { err = String((e as { stderr?: string }).stderr); }
        expect(err).toContain('no MONGODB_URI');
        expect(err).not.toContain('usage');
    });

    it('the copy in the .mjs gives the same markup and cap as lib/order-calc.ts', () => {
        let seed = 7;
        const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        for (let k = 0; k < 300; k++) {
            const gaps = Array.from({ length: Math.floor(rnd() * 520) }, () => (rnd() - 0.45) * 0.04);
            expect(markupMjs(gaps)).toBe(markupFromGaps(gaps));
            const P = 1000 + Math.floor(rnd() * 90000);
            expect(capOfMjs(P, markupMjs(gaps))).toBe(capOf(P, markupFromGaps(gaps)));
        }
    });
});

describe('choice rule (B194)', () => {
    const row = (window: number, fillRate: number, avgOverpayPct: number) => ({ window, days: 1000, filled: 0, fillRate, avgOverpayPct, stabilityPp: 0.01 });
    it('lowest average among the windows at or over 97%', () => {
        expect(FILL_RATE_FLOOR).toBe(0.97);
        expect(chooseWindow([row(60, 0.98, -0.010), row(120, 0.975, -0.030), row(250, 0.96, -0.050), row(500, 0.99, -0.020)])).toBe(120);
    });
    it('ties (same at 0.01%) go to the longer window', () => {
        expect(chooseWindow([row(60, 0.98, -0.0201), row(120, 0.98, -0.0199), row(250, 0.98, -0.0204), row(500, 0.969, -0.05)])).toBe(250);
    });
    it('none at 97% keeps 60', () => {
        expect(FALLBACK_WINDOW).toBe(60);
        expect(chooseWindow([row(60, 0.96, -0.01), row(120, 0.95, -0.02), row(250, 0.9, -0.03), row(500, 0.8, -0.04)])).toBe(60);
        // the router's QQQI run (2026-12-11): 120 / 250 / 500 all round to -0.02%, so the longest wins
        expect(chooseWindow([row(60, 0.9681, -0.016), row(120, 0.9742, -0.017), row(250, 0.9772, -0.019), row(500, 0.9788, -0.017)])).toBe(500);
    });
    it('the window in lib/order-calc.ts is what the rule picks on the QQQ fixture (10 years)', () => {
        expect(chooseWindow(backtestWindows(qqq, { from: '2016-12-03' }))).toBe(MARKUP_WINDOW);
    });
});

describe('protocol v2 window, kept in v4 (B195; v3/v4 = 2027-01-02 measurement fixes)', () => {
    it('the window change is a protocol version with its effective date', () => {
        expect(PROTOCOL_VERSION).toBe(4);
        expect(PROTOCOL.version).toBe(4);
        expect(PROTOCOL.markupWindow).toEqual({ window: MARKUP_WINDOW, before: 60, since: MARKUP_WINDOW_SINCE, reason: expect.stringContaining('backtest') });
        expect(MARKUP_WINDOW_BEFORE).toBe(60);
        expect(markupWindowOn('2026-12-11')).toBe(60);
        expect(markupWindowOn(MARKUP_WINDOW_SINCE)).toBe(MARKUP_WINDOW);
    });

    it('each cycle carries its window; totals are kept apart before and after the change', () => {
        expect(cycleMarkupWindow({ d1: '2026-11-03', next: '2026-12-01' })).toBe(60);
        expect(cycleMarkupWindow({ d1: '2026-12-01', next: '2027-01-02' })).toBeNull();
        expect(cycleMarkupWindow({ d1: '2027-01-04', next: '2027-02-02' })).toBe(MARKUP_WINDOW);
        const r = (key: string, d1: string, next: string, timingUsd: number): CycleRow => ({
            key, d1, next, account: 'schwab', onPlan: true, symbol: 'QQQI', status: 'done', buys: 4, offPlan: 0, qty: 10, feesCents: 0, avgA: 50, avgB: 50,
            p1: 50, tradingDays: 20, timingUsd, splitVsLumpUsd: 1, markupWindow: cycleMarkupWindow({ d1, next }),
        });
        const groups = cycleTotalsByWindow([
            r('2027-01', '2027-01-04', '2027-02-02', 3), r('2026-12', '2026-12-01', '2027-01-04', 2),
            r('2026-11', '2026-11-03', '2026-12-01', 1), r('2026-10', '2026-10-01', '2026-11-03', 1),
        ]);
        expect(groups.map((g) => [g.markupWindow, g.totals.cycles, g.totals.timingUsd])).toEqual([[60, 2, 2], [null, 1, 2], [MARKUP_WINDOW, 1, 3]]);
    });
});

describe('one window everywhere (B196)', () => {
    const fresh = assessFreshness('2027-03-01', new Date('2027-03-02T12:00:00Z'));
    // 700 sessions: an early stretch with big gaps, then 600 quiet ones
    const bars = Array.from({ length: 700 }, (_, i) => {
        const d = new Date(Date.UTC(2024, 4, 1) + i * 86400000).toISOString().slice(0, 10);
        return { date: d, open: i % 5 === 0 && i < 150 ? 51 : 50.01, close: 50, low: 49.9, high: 51 };
    });
    // relabel the last bar as 2027-03-01 so "now" is after MARKUP_WINDOW_SINCE
    bars[bars.length - 1] = { ...bars[bars.length - 1], date: '2027-03-01' };

    it('the order card reference (/plan and the Overview) uses MARKUP_WINDOW gaps', () => {
        const ref = referenceFromBars('QQQI', bars, fresh, new Date('2027-03-02T12:00:00Z'))!;
        expect(ref.window).toBe(MARKUP_WINDOW);
        expect(ref.gaps).toBe(Math.min(MARKUP_WINDOW, 699));
        expect(ref.markup).toBe(markupFromGaps(gapsFromBars(bars, 699, MARKUP_WINDOW)));
        // before the change it used 60
        const old = referenceFromBars('QQQI', bars.slice(0, 300), assessFreshness(bars[299].date, new Date(`${bars[300].date}T12:00:00Z`)), new Date(`${bars[300].date}T12:00:00Z`))!;
        expect([old.window, old.gaps]).toEqual([60, 60]);
    });

    it('the stock card and the decision chart use the same window (stockMarkup, its default window)', () => {
        expect(stockMarkup(bars)).toBe(markupFromGaps(gapsFromBars(bars, 699, MARKUP_WINDOW), { min: STOCK_MARKUP_MIN, max: STOCK_MARKUP_MAX }));
        expect(gapsFromBars(bars)).toHaveLength(Math.min(MARKUP_WINDOW, 699));
    });

    it('the shadow replay uses the window in force on its buy date', () => {
        const p = predictWeek(bars, '2027-03-02')!;
        expect(p.predictedLimit).toBe(capOf(5000, markupFromGaps(gapsFromBars(bars, 699, MARKUP_WINDOW))));
    });

    it('no caller sets its own window or history length', () => {
        for (const f of ['lib/market/reference.ts', 'lib/stock-store.ts', 'lib/shadow/simulate.ts']) {
            const src = read(f);
            expect(src).not.toMatch(/gapsFromBars\([^)]*,\s*\d+\)/);
            expect(src).not.toMatch(/daysAgo\(186\)/);
        }
        expect(read('lib/market/reference.ts')).toContain('MARKUP_HISTORY_DAYS');
        expect(read('lib/stock-store.ts')).toContain('MARKUP_HISTORY_DAYS');
        expect(MARKUP_HISTORY_DAYS * 252 / 365).toBeGreaterThan(MARKUP_WINDOW + 1);
        // the card's own text names the window
        const zh = JSON.parse(read('messages/zh.json'));
        expect(zh.Calculator?.rule1 ?? JSON.stringify(zh)).toContain(String(MARKUP_WINDOW));
    });
});
