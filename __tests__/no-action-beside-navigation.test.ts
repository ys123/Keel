import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// 2026-12-13 "tabs and cards don't respond": a server action goes through the App Router's queue. A navigation that
// starts while one is pending discards it and queues a router refresh, which could leave the navigation hanging for
// good (found with a real browser: 5 of 12 decision/watch switches, ledger cards on most page loads). So the browser
// never fires a server action on its own (on mount, on a timer, while typing, next to a link click): those go over
// /api/background (lib/background) or a beacon (lib/beacon.ts). Server actions stay for deliberate saves.

const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|jsx?)$/.test(f) ? [p] : [];
});
const clientFiles = [...walk('components'), ...walk('app'), ...walk('hooks')]
    .map((p) => ({ p, src: readFileSync(p, 'utf8') }))
    .filter(({ src }) => /^\s*['"]use client['"]/.test(src));
const actionImports = (src: string) => [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]@\/lib\/actions\/[^'"]+['"]/g)]
    .flatMap((m) => m[1].split(',').map((n) => n.trim()).filter((n) => n && !n.startsWith('type ')));

const registry = readFileSync('lib/background/registry.ts', 'utf8');
const registryBody = registry.slice(registry.indexOf('export const BACKGROUND = {'), registry.indexOf('};', registry.indexOf('export const BACKGROUND = {'))).replace(/\/\/.*$/gm, '');
const background = [...registryBody.matchAll(/\b([a-zA-Z]+)\b/g)].map((m) => m[1]).filter((n) => !['export', 'const', 'BACKGROUND'].includes(n));
// What a page calls by itself is a read; a read is never a server action. A quick save from a button is fine as one.
const AUTOMATIC = /^(get|fetch|list|search|check)[A-Z]/;
// 2026-12-16 the user asked for the search palette's original search back (a server action, as upstream). It runs
// only while the user types in the open palette; the one exception, kept to that file.
const ALLOWED: Record<string, string[]> = { 'components/SearchCommand.tsx': ['searchStocksForPalette'] };

describe('no server action fired beside a navigation', () => {
    it('client components take reads and counters from lib/background or lib/beacon, not from lib/actions', () => {
        const bad = clientFiles.flatMap(({ p, src }) => actionImports(src).filter((n) => (AUTOMATIC.test(n) || background.includes(n)) && !ALLOWED[p.replace(/\\/g, '/')]?.includes(n)).map((n) => `${p}: ${n}`));
        expect(bad).toEqual([]);
    });
    it('no server action is called from an effect or a timer', () => {
        const bad = clientFiles.flatMap(({ p, src }) => actionImports(src).filter((n) => {
            const call = new RegExp(`(useEffect\\(\\(\\)\\s*=>[^\\n]*\\b${n}\\(|setInterval\\([^\\n]*\\b${n}\\(|setTimeout\\([^\\n]*\\b${n}\\()`);
            return call.test(src);
        }).map((n) => `${p}: ${n}`));
        expect(bad).toEqual([]);
    });
    it('every background function has a browser wrapper of the same name', () => {
        const client = readFileSync('lib/background/client.ts', 'utf8');
        expect(background.length).toBeGreaterThan(10);
        for (const n of background) expect(client).toContain(`export const ${n} = bind('${n}');`);
    });
    it('page views and view switches go out as beacons', () => {
        expect(readFileSync('components/PageViewBeacon.tsx', 'utf8')).toContain("sendBehavior({ type: 'page_view'");
        expect(readFileSync('components/chart/ViewToggle.tsx', 'utf8')).toContain("sendBehavior({ type: 'view_switch'");
        const counters = clientFiles.flatMap(({ p, src }) => actionImports(src).filter((n) => /^record(PageView|ViewSwitch)$/.test(n)).map((n) => `${p}: ${n}`));
        expect(counters).toEqual([]);
    });
});

describe('switches answer at once and never lock the page', () => {
    it('Profile tabs and watchlist lists dim at most, never pointer-events-none', () => {
        for (const p of ['components/profile/ProfileTabs.tsx', 'components/watchlist/ListSwitch.tsx']) expect(readFileSync(p, 'utf8')).not.toContain('pointer-events-none');
    });
    it('query-string switches go through useSwitchNavigation (refresh rescue for a navigation Next leaves hanging)', () => {
        for (const p of ['components/profile/ProfileTabs.tsx', 'components/watchlist/ListSwitch.tsx', 'components/chart/ViewToggle.tsx']) {
            const src = readFileSync(p, 'utf8');
            expect(src).toContain('useSwitchNavigation()');
            expect(src).not.toMatch(/from 'next\/link'/);
        }
        const hook = readFileSync('hooks/useSwitchNavigation.ts', 'utf8');
        expect(hook).toMatch(/setTimeout\(\(\) => router\.refresh\(\), RESCUE_MS\)/);
        expect(hook).toMatch(/window\.location\.assign\(target\.current\)/);
    });
    it('ledger Portfolio cards switch on the client (no navigation, no next/link)', () => {
        const page = readFileSync('app/(root)/ledger/page.tsx', 'utf8');
        expect(page).toContain('AccountSwitchProvider');
        expect(page).not.toMatch(/from 'next\/link'/);
        const sw = readFileSync('components/ledger/AccountSwitch.tsx', 'utf8');
        expect(sw).toContain('window.history.pushState');
        expect(sw).toContain('ring-inset');
    });
});
