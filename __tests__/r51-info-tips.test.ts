import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, TYPE, type MessageFormatElement } from '@formatjs/icu-messageformat-parser';

// R51: long explanations live behind InfoTip; Panel subtitles stay one short line; what blocks an action or moves money
// stays visible.
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const walk = (dir: string): string[] => readdirSync(join(root, dir)).flatMap((f) => {
    const p = join(dir, f);
    return statSync(join(root, p)).isDirectory() ? walk(p) : /\.tsx$/.test(f) ? [p] : [];
});
const sources = [...walk('app'), ...walk('components')].map((p) => ({ p, s: read(p) }));
const messages = { zh: JSON.parse(read('messages/zh.json')), en: JSON.parse(read('messages/en.json')) };
const get = (d: Record<string, unknown>, path: string) => path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], d) as string | undefined;

// Length of a message as it shows: an argument counts as 4 characters (a short date or number), plural and select as
// their `other` branch.
function shownLength(message: string): number {
    const walkEl = (els: MessageFormatElement[]): number => els.reduce((n, el) => {
        if (el.type === TYPE.literal) return n + [...el.value].length;
        if (el.type === TYPE.plural || el.type === TYPE.select) return n + walkEl(el.options.other?.value ?? []);
        if (el.type === TYPE.pound) return n + 2;
        return n + 4;
    }, 0);
    return walkEl(parse(message));
}

// Every Panel subtitle in the app, as namespace.key. The scan below fails when a new `sub={x('key'...` appears that
// is not listed here, so the list can't fall behind.
const PANEL_SUBS = [
    'EtfPreCheck.pendingSub',
    'WatchlistPage.symbolsSub', 'WatchlistPage.alertsSubActive', 'WatchlistPage.alertsSubPaused',
    'Performance.shadowSub', 'Performance.policySub', 'Performance.fundingSub', 'Performance.behaviorSub', 'Performance.watchSub',
    'Performance.boundarySub', 'Performance.stockSub', 'Performance.protocolSub', 'Performance.yearSub', 'Performance.cycleSub',
    'LedgerPage.holdingsSub', 'LedgerPage.reconcileSub', 'LedgerPage.reconcileNone', 'LedgerPage.audit.sub', 'LedgerPage.audit.stockSub',
    'LedgerPage.entriesSub', 'LedgerPage.ibkrNotConnected', 'LedgerPage.lastImport', 'LedgerPage.neverImported',
    'LedgerPage.manualSub', 'LedgerPage.pendingEventsSub',
    'StockPage.viaSource', 'StockPage.financialsTableSub', 'StockPlan.sub', 'StockOrders.sub', 'EtfProfile.viaAlphaVantage', 'EtfProfile.holdingsSub',
    'Chart.watchSub', 'Chart.decisionSub', 'Dashboard.totalReturnSub', 'Market.compareSub',
    'ProfilePage.policySub', 'ProfilePage.brokerConnectionSub', 'ProfilePage.apiKeysSub', 'ProfilePage.detailsSub',
    'ProfilePage.dataSourcesSub', 'ProfilePage.signInMethodsSub', 'ProfilePage.passwordSub',
];
// Exceptions, each with its reason
const SUB_ALLOWLIST: Record<string, string> = {
    'LedgerPage.lastImport': 'the last import\'s time and counts: numbers, kept visible (R51 "numbers and dates stay")',
    'LedgerPage.ibkrNotConnected': 'not connected: the one sentence that says what to do next (R51 keeps it visible)',
};

describe('R51 Panel subtitles (B175)', () => {
    it('every subtitle used in a Panel is listed', () => {
        const used = new Set<string>();
        for (const { s } of sources) for (const m of s.matchAll(/sub=\{[^}]*?\b[a-zA-Z]+\('([A-Za-z.]+)'/g)) used.add(m[1]);
        const listed = new Set(PANEL_SUBS.map((k) => k.split('.').slice(1).join('.')));
        for (const k of used) expect(listed.has(k) || listed.has(k.split('.').at(-1)!), `sub key ${k} is not in PANEL_SUBS`).toBe(true);
    });

    it.each(PANEL_SUBS.filter((k) => !(k in SUB_ALLOWLIST)))('%s: zh ≤ 24 characters, en ≤ 80', (key) => {
        const zh = get(messages.zh, key);
        const en = get(messages.en, key);
        expect(zh, key).toBeTypeOf('string');
        expect(shownLength(zh!), `${key}: ${zh}`).toBeLessThanOrEqual(24);
        expect(shownLength(en!), `${key}: ${en}`).toBeLessThanOrEqual(80);
    });
});

describe('R51 what must stay visible (B176)', () => {
    // Blocking reasons, cooling-off, the HTTP warning, the /plan steps, token expiry
    const MUST_SHOW = [
        'importStale', 'importNever', 'cashShort', 'stale', 'coolingNote', 'insecureWarning',
        'stepAmount', 'stepPlaced', 'stepFilled', 'placeBy', 'ibkrTokenExpiring', 'ibkrTokenExpired', 'pausedTitle',
    ];
    // Text inside an InfoTip, or a Panel's info={...}
    const hidden = sources.flatMap(({ s }) => [
        ...[...s.matchAll(/<InfoTip\b[\s\S]*?<\/InfoTip>/g)].map((m) => m[0]),
        ...[...s.matchAll(/\binfo=\{(?:<>[\s\S]*?<\/>|[^}]*)\}/g)].map((m) => m[0]),
    ]).join('\n');
    const all = sources.map(({ s }) => s).join('\n');

    it.each(MUST_SHOW)('%s is rendered as text, never behind an icon', (key) => {
        expect(all).toMatch(new RegExp(`\\b[a-zA-Z]+\\('${key}'`));
        expect(hidden).not.toMatch(new RegExp(`'${key}'`));
    });

    it('InfoTip is used across the pages, with labels', () => {
        const tips = sources.filter(({ s }) => /<InfoTip\b|\binfo=\{/.test(s)).map(({ p }) => p);
        expect(tips.length).toBeGreaterThanOrEqual(12);
        for (const { s } of sources) for (const m of s.matchAll(/<InfoTip(?![\w.])([^>]*)>/g)) expect(m[1]).toMatch(/label=/);
    });
});
