// Fixes from the 2026-12-15 test report (OpenStock_功能测试报告.md): the pure parts. The rest: fill-quality.test.ts
// (BUG-05/06), ibkr-parse-bug08.test.ts (BUG-08), order-settings.test.ts (BUG-17), r64-freshness.test.tsx (BUG-07/18).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isSameOrigin } from '@/lib/http/same-origin';
import { moneyProblem } from '@/components/calculator/Calculator';
import { localMatches, mergeResults } from '@/components/SearchCommand';

const h = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });

describe('BUG-01: /api/background accepts the page it was opened from', () => {
    it('Origin matching the Host the browser used passes, whatever address the server listens on', () => {
        expect(isSameOrigin(h({ origin: 'http://192.168.100.1:3000', host: '192.168.100.1:3000' }), {})).toBe(true);
        expect(isSameOrigin(h({ origin: 'http://localhost:3000', host: 'localhost:3000' }), {})).toBe(true);
    });
    it('behind a proxy, X-Forwarded-Host counts; so do BETTER_AUTH_URL and ALLOWED_ORIGINS', () => {
        expect(isSameOrigin(h({ origin: 'https://stocks.example', host: 'openstock:3000', 'x-forwarded-host': 'stocks.example' }), {})).toBe(true);
        expect(isSameOrigin(h({ origin: 'http://nas.lan:3000', host: 'openstock:3000' }), { BETTER_AUTH_URL: 'http://nas.lan:3000' })).toBe(true);
        expect(isSameOrigin(h({ origin: 'http://10.0.0.2:3000', host: 'openstock:3000' }), { ALLOWED_ORIGINS: 'http://x.lan, http://10.0.0.2:3000' })).toBe(true);
    });
    it('another site, a null origin or a malformed one is refused; no Origin at all is allowed', () => {
        expect(isSameOrigin(h({ origin: 'https://evil.example', host: '192.168.100.1:3000' }), { BETTER_AUTH_URL: 'http://localhost:3000' })).toBe(false);
        expect(isSameOrigin(h({ origin: 'null', host: '192.168.100.1:3000' }), {})).toBe(false);
        expect(isSameOrigin(h({ origin: 'not a url', host: 'x' }), {})).toBe(false);
        expect(isSameOrigin(h({ host: '192.168.100.1:3000' }), {})).toBe(true);
    });
    it('the route no longer compares with req.nextUrl.origin and says why it refuses', () => {
        const src = readFileSync('app/api/background/route.ts', 'utf8');
        expect(src).not.toContain('nextUrl.origin');
        expect(src).toContain('isSameOrigin(req.headers)');
        expect(src).toContain('fail(403, "cross_origin")');
        expect(src).toContain('fail(404, "unknown_name")');
    });
});

describe('BUG-02: a policy that could not be read is not "no policy"', () => {
    const src = readFileSync('components/calculator/Calculator.tsx', 'utf8');
    it('no orders until the policy is read, and a failure shows an error instead of the defaults', () => {
        expect(src).toContain('if (policyReady && C > 0 && P > 0');
        expect(src).toContain('data-guard="policy_failed"');
        expect(src).not.toContain('.catch(() => setPolicy(null))');
    });
});

describe('BUG-12: money inputs', () => {
    it('only a positive number with at most two decimals is accepted', () => {
        expect(moneyProblem('')).toBeNull();
        expect(moneyProblem('1000')).toBeNull();
        expect(moneyProblem('20.10')).toBeNull();
        expect(moneyProblem('-100')).toBe('notPositive');
        expect(moneyProblem('0')).toBe('notPositive');
        expect(moneyProblem('abc')).toBe('notNumber');
        expect(moneyProblem('1.234')).toBe('tooManyDecimals');
    });
});

describe('BUG-03: search', () => {
    const pinned = [{ symbol: 'NVDA', company: 'NVIDIA Corp' }, { symbol: 'QQQI', company: 'NEOS Nasdaq-100 High Income ETF' }];
    it('watchlist symbols match locally, by symbol prefix or name', () => {
        expect(localMatches('nvd', pinned).map((s) => s.symbol)).toEqual(['NVDA']);
        expect(localMatches('nasdaq', pinned).map((s) => s.symbol)).toEqual(['QQQI']);
        expect(localMatches(' ', pinned)).toEqual([]);
    });
    it('local matches come first and are not repeated', () => {
        const local = localMatches('NVDA', pinned);
        const remote = [{ symbol: 'NVDA', name: 'NVIDIA', exchange: 'US', type: 'Common Stock', isInWatchlist: false }, { symbol: 'NVDL', name: 'x', exchange: 'US', type: 'ETP', isInWatchlist: false }];
        expect(mergeResults(local, remote).map((s) => s.symbol)).toEqual(['NVDA', 'NVDL']);
    });
    it('the palette uses the original search server action and shows a failure apart from "no match"', () => {
        const src = readFileSync('components/SearchCommand.tsx', 'utf8');
        expect(src).toContain("import { searchStocksForPalette } from '@/lib/actions/finnhub.actions'");
        expect(src).toContain('data-search-failed');
    });
});

describe('BUG-14/19: stock pages', () => {
    it('an unknown US symbol is a 404 and the page has a title', () => {
        const src = readFileSync('app/(root)/stocks/[symbol]/page.tsx', 'utf8');
        expect(src).toContain('notFound()');
        expect(src).toContain('export async function generateMetadata');
        expect(readFileSync('app/(root)/watchlist/page.tsx', 'utf8')).toContain('export async function generateMetadata');
    });
});

describe('BUG-21: no stray English in the Chinese interface', () => {
    it('zh.json says 个人资料, not Profile, and has no "Cash Position"', () => {
        const zh = readFileSync('messages/zh.json', 'utf8');
        expect(zh).not.toMatch(/(?<![A-Za-z_])Profile(?![A-Za-z_])/);
        expect(zh).not.toContain('Cash Position');
    });
});
