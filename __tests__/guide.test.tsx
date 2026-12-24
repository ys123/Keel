import { mkdtempSync, readdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import zh from '@/messages/zh.json';
import { headingsOf, updatedOf, withoutTitle } from '@/lib/guide-parse';
import { POWER_MAX_STORED, STARTER_MAX_STORED } from '@/lib/tiingo-plan';

// R53: the user guide (B182–B191, B207). B182 is in sidebar.test.tsx and B183 in middleware-matcher.test.ts.

const DOC = readFileSync('docs/USER_GUIDE.md', 'utf8');
const anchors = new Set(headingsOf(DOC).map((h) => h.id));

// Where the page reads the guide from: a temp file the test can change (B184)
const dir = mkdtempSync(join(tmpdir(), 'guide-'));
const temp = join(dir, 'USER_GUIDE.md');
writeFileSync(temp, DOC);

vi.mock('@/lib/guide', async () => {
    const actual = await vi.importActual<typeof import('@/lib/guide')>('@/lib/guide');
    return { ...actual, readGuide: () => actual.readGuide(temp) };
});
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
const redirect = vi.fn((to: string) => { throw new Error(`redirect ${to}`); });
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
const session = vi.fn<() => Promise<unknown>>(async () => ({ user: { id: 'u1' } }));
vi.mock('@/lib/better-auth/auth', () => ({ getSession: () => session() }));
vi.mock('@/lib/secrets/api-keys', () => ({ getTiingoCredentials: async () => ({ key: 'k', plan: 'power' }) }));
const fmt = (ns: Record<string, string>) => (key: string, vals: Record<string, unknown> = {}) =>
    ns[key].replace(/\{(\w+)\}/g, (_, k: string) => String(vals[k]));
vi.mock('next-intl/server', () => ({
    getTranslations: async (ns: string) => fmt((zh as unknown as Record<string, Record<string, string>>)[ns]),
    getLocale: async () => 'zh',
}));

import GuidePage from '@/app/guide/page';

const renderPage = async () => renderToString(await GuidePage());

/** The text of the `##` section whose anchor is `id`, up to the next `##`. */
function section(id: string): string {
    const start = DOC.search(new RegExp(`^## .*\\{#${id}\\}\\s*$`, 'm'));
    expect(start, `section #${id}`).toBeGreaterThanOrEqual(0);
    const rest = DOC.slice(start + 3);
    const end = rest.search(/^## /m);
    return end < 0 ? rest : rest.slice(0, end);
}

beforeAll(() => {
    process.env.APP_VERSION = '0.1.0';
    process.env.GIT_SHA = 'abc1234';
});

describe('B184 one source', () => {
    it('/guide renders docs/USER_GUIDE.md, and a change to the file shows on the next request', async () => {
        writeFileSync(temp, '<!-- updated: 2030-01-02 -->\n# t\n\n## 测试 | 临时标题 {#tmp}\n\n临时正文 ABC。\n');
        const html = await renderPage();
        expect(html).toContain('临时标题');
        expect(html).toContain('临时正文 ABC。');
        expect(html).toContain('最后更新 2030-01-02');
        writeFileSync(temp, '# t\n\n## 改过的标题 {#tmp2}\n');
        const again = await renderPage();
        expect(again).toContain('改过的标题');
        expect(again).not.toContain('临时正文');
        writeFileSync(temp, DOC);
    });

    it('no second copy of the text in code', () => {
        const code = [
            readFileSync('app/guide/page.tsx', 'utf8'),
            ...readdirSync('components/guide').map((f) => readFileSync(join('components/guide', f), 'utf8')),
        ].join('\n');
        for (const line of ['更深，而不是更强', '数据存储规则', '用户做过的决定', '版本记录', '常见问题']) expect(code).not.toContain(line);
    });

    it('the image ships the file next to server.js', () => {
        expect(readFileSync('Dockerfile', 'utf8')).toMatch(/COPY --from=build [^\n]*docs\/USER_GUIDE\.md \.\/docs\/USER_GUIDE\.md/);
    });

    it('needs a session', async () => {
        session.mockResolvedValueOnce(null);
        await expect(renderPage()).rejects.toThrow('redirect /sign-in');
    });
});

describe('B185 layout', () => {
    it('hero, a SectionHead per ##, tables, numbered flows, callouts, the feature grid and a contents list', async () => {
        writeFileSync(temp, DOC);
        const html = await renderPage();
        expect(html).toContain('data-guide-hero');
        expect(html).toContain(zh.Guide.title);
        const h2 = headingsOf(withoutTitle(DOC)).filter((h) => h.level === 2);
        expect(h2.length).toBe(11);
        expect(html.match(/data-section-head/g)?.length).toBe(h2.length - 1);
        for (const h of h2.filter(h => h.id !== "dev")) expect(html).toContain(`id="${h.id}"`);
        expect(html).not.toContain('id="dev"');
        expect(html).toMatch(/class="data-table guide-table"/);
        expect(html).toContain('data-flow-list');
        expect(html).toContain('data-callout="note"');
        expect(html.match(/data-icon-card/g)?.length).toBe(9);
        expect(html).toContain('data-guide-toc');
        // every h2 and h3 is in the contents and linkable
        for (const h of headingsOf(withoutTitle(DOC)).filter((x) => x.level <= 3 && !/^dev(?:-|$)/.test(x.id))) expect(html).toContain(`href="#${h.id}"`);
        // no raw HTML from the file, and no bold that Markdown failed to parse (CJK next to a link or punctuation)
        expect(html).not.toContain('<!--');
        expect(html.replace(/<[^>]+>/g, '')).not.toContain('**');
    });

    it('tables wrap (the guide-table override of data-table)', () => {
        const css = readFileSync('app/globals.css', 'utf8');
        expect(css).toMatch(/\.guide-table td \{[^}]*white-space: normal/);
    });
});

describe('B186 every page', () => {
    it('each sidebar route, each app/(root) page and the guide itself has a section', async () => {
        const { NAV } = await import('@/components/shell/Sidebar');
        const dirs = readdirSync('app/(root)', { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
        const routes = new Set([...NAV.map((n) => n.href.slice(1)), ...dirs, 'guide']);
        for (const r of routes) expect(anchors, `#page-${r}`).toContain(`page-${r}`);
    });

    it('each Profile panel id has a section', () => {
        const src = readFileSync('components/profile/ProfileSections.tsx', 'utf8');
        const ids = [...src.matchAll(/<Panel[^>]*\bid="([a-z-]+)"/g)].map((m) => m[1]);
        expect(ids.length).toBeGreaterThanOrEqual(7);
        for (const id of ids) expect(anchors, `#profile-${id}`).toContain(`profile-${id}`);
    });
});

describe('B187 every formula', () => {
    const FILES = [
        'lib/order-calc.ts', 'lib/review/cycle.ts', 'lib/review/xirr.ts', 'lib/review/withholding.ts', 'lib/review/protocol.ts',
        'lib/ledger/entry-audit.ts', 'lib/base-rates.ts', 'lib/review/fill-quality.ts', 'lib/etf-check.ts',
        'lib/market/daily-bars.ts', 'lib/tiingo-plan.ts', 'lib/review/markup-window-check.mjs',
    ];
    it('the formulas section names each file, and each file exists', () => {
        const text = section('formulas');
        for (const f of FILES) {
            expect(text, f).toContain(`\`${f}\``);
            expect(existsSync(f), f).toBe(true);
        }
    });

    it('every code and test path the guide names exists', () => {
        const paths = new Set([...DOC.matchAll(/`((?:lib|__tests__|components|database|scripts|app)\/[A-Za-z0-9_./[\]-]+\.(?:ts|tsx|mjs|sh))`/g)].map((m) => m[1]));
        expect(paths.size).toBeGreaterThan(20);
        for (const p of paths) expect(existsSync(p), p).toBe(true);
    });
});

describe('B188 InfoTip links', () => {
    it('every guide anchor an InfoTip or Panel links to exists', () => {
        const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
            e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith('.tsx') ? [join(d, e.name)] : []);
        const used = new Set<string>();
        for (const f of [...files('components'), ...files('app')]) {
            for (const m of readFileSync(f, 'utf8').matchAll(/\bguide=(?:"([a-z0-9-]+)"|\{'([a-z0-9-]+)'\})/g)) used.add(m[1] ?? m[2]);
        }
        expect(used.size).toBeGreaterThanOrEqual(20);
        for (const a of used) expect(anchors, `#${a}`).toContain(a);
    });

    it('every in-page link of the guide points at a heading', () => {
        for (const m of DOC.matchAll(/\]\(#([a-z0-9-]+)\)/g)) expect(anchors, `#${m[1]}`).toContain(m[1]);
    });

    it('anchors are unique', () => {
        const ids = headingsOf(DOC).map((h) => h.id);
        expect(new Set(ids).size).toBe(ids.length);
    });
});

describe('B189 version history', () => {
    it('lists the start and batches one to nine with their PR ranges', () => {
        const text = section('history');
        for (const b of ['起点', '第一批', '第二批', '第三批', '第四批', '第五、六批', '第七批', '第八批', '第九批']) expect(text, b).toContain(b);
        for (const r of ['#1–#18', '#19–#32', '#33–#38', '#40–#48', '#49–#56', '#57–#64', '#65', '#66', '#67–#74', '#75–#90', '#91–#97']) expect(text, r).toContain(r);
        // newest first
        expect(text.indexOf('第九批')).toBeLessThan(text.indexOf('第八批'));
    });

    it('the hero shows the version and the build commit, injected at build time', async () => {
        writeFileSync(temp, DOC);
        const html = await renderPage();
        expect(html).toContain('版本 0.1.0 · abc1234');
        expect(html).toContain('Tiingo Power');
        expect(readFileSync('next.config.ts', 'utf8')).toMatch(/env: \{ APP_VERSION: appVersion, GIT_SHA: gitSha \}/);
        expect(readFileSync('Dockerfile', 'utf8')).toMatch(/ARG GIT_SHA[\s\S]*ENV GIT_SHA=\$GIT_SHA[\s\S]*RUN npm run build/);
        expect(readFileSync('.github/workflows/docker-image.yml', 'utf8')).toContain('GIT_SHA=${{ github.sha }}');
    });
});

describe('B190 decisions', () => {
    it('lists the three things not to do from batch 8, R48, and the two storage rules', () => {
        const text = section('decisions');
        expect(text).toMatch(/端口[^\n]*只绑某个内网地址/);
        expect(text).toMatch(/不做\*\*局域网 HTTPS/);
        expect(text).toMatch(/IBKR 令牌表单在 HTTP 下禁用/);
        expect(text).toMatch(/R48（QQQI vs QQQ 对照）不要/);
        expect(text).toContain('Power 查过的都存');
        expect(text).toContain('Starter 持仓和篮子必存');
        expect(text).toContain('15%');
        expect(text).toContain('30% 预扣');
    });
});

describe('B191 data storage table', () => {
    it('has the seven rows, and its limits match lib/tiingo-plan.ts', () => {
        const text = section('data-storage');
        const rows = text.split('\n').filter((l) => l.startsWith('|')).slice(2);
        expect(rows).toHaveLength(7);
        expect(text).toContain(`合计最多 ${STARTER_MAX_STORED} 个`);
        expect(text).toContain(`安全上限默认 ${POWER_MAX_STORED.toLocaleString("en-US")} 个`);
        expect(text).toContain(`即使超过 ${STARTER_MAX_STORED} 个也存`);
        expect(text).toContain(`自选超出 ${STARTER_MAX_STORED} 个的部分`);
    });

    it('stored / not stored cells render as green and grey badges', async () => {
        writeFileSync(temp, DOC);
        const html = await renderPage();
        const from = html.indexOf('id="data-storage"');
        const table = html.slice(from, html.indexOf('</table>', from));
        expect(table.match(/class="pill is-up" data-badge="stored"/g)?.length).toBe(9);
        expect(table.match(/class="pill" data-badge="not-stored"/g)?.length).toBe(5);
    });
});

describe('B207 batch nine features in four places', () => {
    it.each(['markup-window', 'fill-quality', 'etf-precheck'])('%s is in the flow, the pages, the formulas and the history', (id) => {
        for (const s of ['monthly-flow', 'pages', 'history']) expect(section(s), `${id} in #${s}`).toContain(`#${id}`);
        expect(section('pages')).toContain(`{#${id}}`);
        expect(section('formulas')).toContain(`{#formula-${id}}`);
    });
});

describe('guide parsing', () => {
    it('anchors, kickers and the updated date', () => {
        const h = headingsOf('## 甲 | 乙 {#a-b}\n### 丙 `/x`\n```\n## 不算\n```\n#### 丁 {#d}');
        expect(h).toEqual([
            { level: 2, id: 'a-b', title: '乙', kicker: '甲' },
            { level: 3, id: 's-2', title: '丙 /x', kicker: null },
            { level: 4, id: 'd', title: '丁', kicker: null },
        ]);
        expect(updatedOf(DOC)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(withoutTitle('<!-- updated: 2026-01-01 -->\n# 标题\n正文')).toBe('正文');
    });
});

describe('B249 batch ten in the guide', () => {
    it('has the four anchors', () => {
        for (const a of ['portfolio', 'profile-tabs', 'display-only', 'data-freshness', 'profile-portfolio']) expect(anchors, `#${a}`).toContain(a);
    });
    it('the decisions list the four batch-ten decisions', () => {
        const text = section('decisions');
        expect(text).toMatch(/横向 tab[^\n]*两栏作废/);
        expect(text).toMatch(/Portfolio 由用户命名[^\n]*不写死券商/);
        expect(text).toMatch(/页面只展示，配置只在 Profile/);
        expect(text).toMatch(/Finnhub key 可以在 Profile 保存[^\n]*`\.env`[^\n]*后备/);
    });
    it('Profile lists the six tabs; the Portfolio section says what the three fields mean and how cash is worked out', () => {
        const sub = (id: string) => { const i = DOC.search(new RegExp(`^#{3,4} .*\\{#${id}\\}\\s*$`, 'm')); expect(i, id).toBeGreaterThanOrEqual(0); const r = DOC.slice(i + 4); return r.slice(0, r.search(/^#{2,4} /m)); };
        const tabs = sub('profile-tabs');
        for (const q of ['plan', 'portfolio', 'broker', 'data', 'prefs', 'security']) expect(tabs).toContain(`\`${q}\``);
        const p = sub('portfolio');
        for (const w of ['**名字**', '**数据来源**', '**用途**', '**现金**', '**归档**', '**删除**']) expect(p).toContain(w);
    });
    it('every batch-ten history row has its PR number', () => {
        const rows = section('history').split('\n').filter((l) => l.startsWith('| 第十批'));
        // the ten R rows, plus later fixes on batch ten (the review, #112)
        expect(rows.length).toBeGreaterThanOrEqual(10);
        for (const r of rows) expect(r).toMatch(/\| #\d+ \|$/);
    });
});
