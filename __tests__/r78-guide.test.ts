import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import zh from '@/messages/zh.json';
import { headingsOf } from '@/lib/guide-parse';
import { LAYERS } from '@/lib/chart/layers';

// R78: the guide's watch section, the batch-11 decision and the version row (B293); the watch page still has no
// alerts, push, limit price, order card or order link (B294). B295 is the full lint / tsc / vitest / build run.

const DOC = readFileSync('docs/USER_GUIDE.md', 'utf8');
const anchors = new Set(headingsOf(DOC).map((h) => h.id));

/** The text under one heading, up to the next heading of the same or a higher level. */
const section = (id: string): string => {
    const lines = DOC.split('\n');
    const start = lines.findIndex((l) => l.includes(`{#${id}}`));
    if (start < 0) return '';
    const level = lines[start].match(/^#+/)![0].length;
    const end = lines.findIndex((l, i) => i > start && /^#+ /.test(l) && l.match(/^#+/)![0].length <= level);
    return lines.slice(start, end < 0 ? undefined : end).join('\n');
};

describe('B293 the watch section, decisions and anchors', () => {
    it('every watch anchor and every layer anchor exists', () => {
        for (const id of ['page-market', 'watch-modes', 'watch-layers', 'watch-drawing', 'watch-tools', 'watch-gallery', 'lots-of-charts', 'seasonality', 'watch-shortcuts', 'formula-watch-layers']) {
            expect(anchors.has(id), id).toBe(true);
        }
        for (const l of LAYERS) expect(anchors.has(`layer-${l.kind}`), l.kind).toBe(true);
    });
    it('each sub-section covers what README §15 R78 lists', () => {
        const need: Record<string, RegExp[]> = {
            'watch-modes': [/单图/, /对比/, /多图/, /多周期/, /全屏/, /比值/],
            'watch-layers': [/参数/, /最多 4 个副图/],
            'watch-drawing': [/趋势线/, /斐波那契/, /进复盘/],
            'watch-tools': [/测量/, /数据窗口/, /图表模板/, /标记开关/],
            'lots-of-charts': [/来源/, /区间/, /排序/, /回填/],
            'watch-gallery': [/1 年日线/, /5 年周线/, /全部月线/],
            seasonality: [/只作参考/, /不用于择时/],
        };
        for (const [id, words] of Object.entries(need)) {
            const text = section(id);
            for (const w of words) expect(text, `${id} ${w}`).toMatch(w);
        }
    });
    it('the decision: watch page fully open, only there; decision chart unchanged; still no alerts / push / order entry / order flow; 6,000 cap', () => {
        const entry = section('decisions-do').split('\n').find((l) => l.includes('看盘页全部放开'));
        expect(entry).toBeDefined();
        for (const w of [/2026-12-16/, /只在看盘页/, /决策图不变/, /提醒/, /推送/, /下单入口/, /订单流/, /6,000/, /TIINGO_MAX_STORED/]) expect(entry).toMatch(w);
    });
    it('the version table has the batch-11 row', () => {
        expect(section('history')).toMatch(/\| 第十一批（2026-12-16） \|/);
    });
    it('the code links to anchors that exist (guide= on the watch components)', () => {
        const files = execSync('git ls-files components/chart components/market').toString().trim().split('\n');
        for (const f of files) {
            for (const m of readFileSync(f, 'utf8').matchAll(/guide="([a-z0-9-]+)"/g)) expect(anchors.has(m[1]), `${f} ${m[1]}`).toBe(true);
        }
    });
});

describe('B294 still not on the watch page', () => {
    const files = execSync("git ls-files components/chart components/market 'app/(root)/market' lib/chart").toString().trim().split('\n')
        // the decision chart and its card-limit bridge belong to the decision view, not the watch page
        .filter((f) => !f.endsWith('DecisionChart.tsx') && !f.endsWith('card-limits.ts'));
    it('no alerts, push or notifications', () => {
        for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/\bNotification\b|PushManager|serviceWorker|createAlert|AlertModal|priceAlert/);
    });
    it('no limit price, order card or order link', () => {
        for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/Calculator|getStockLimit|readCardLimits|OrderCard|href=["'`]\/plan/);
        for (const ns of ['Market', 'Watch', 'WatchLayers'] as const) {
            expect(JSON.stringify((zh as Record<string, unknown>)[ns] ?? {}), ns).not.toMatch(/限价|本周下单|下单卡|设置提醒|提醒我/) // Market.sub says "不做提醒和推送", which is allowed;
        }
    });
});
