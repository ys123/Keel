import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    cyclesUntilReview, evaluateProtocol, FOCUS_MIN_BLOCKS, IDLE_DAYS_LIMIT, MDE_FACTOR, MIN_N, mde, PRECISION_PCT, PROTOCOL,
    protocolKey, REGRET_MAX, REVIEW_DATE, summarizeSample, t975, WITHHOLDING_GAP, type ProtocolInput,
} from '@/lib/review/protocol';

// reference/review_results.txt (batch 8): A, B and p1 of the 11 reference cycles, and the protocol lines R49 checks
const text = readFileSync(new URL('./fixtures/review/review_results.txt', import.meta.url), 'utf8');
const cycles = text.split('\n').filter((l) => /^\d{4}-\d{2}\s+\d{4}-\d{2}-\d{2}/.test(l)).map((l) => {
    const [, , , , A, B, , p1] = l.trim().split(/\s+/);
    return { A: +A, B: +B, p1: +p1 };
});
const protocolLine = (label: string) => {
    const l = text.split('\n').find((x) => x.startsWith(label))!;
    const nums = [...l.matchAll(/[-+]?\d+\.\d+|n=\d+/g)].map((m) => m[0]);
    const [n, mean, sd, lo, hi, m] = nums;
    return { n: Number(n.slice(2)), mean: +mean, sd: +sd, lo: +lo, hi: +hi, mde: +m };
};

const base = (over: Partial<ProtocolInput> = {}): ProtocolInput => ({
    today: '2026-12-10', timingPct: [], splitVsLumpPct: [], series: 1, offPlanFills: 0, regretMean: 1.5,
    focus: { on: { blocks: 0, offPlanFills: null, pageViews: null, regretMean: null }, off: { blocks: 0, offPlanFills: null, pageViews: null, regretMean: null } },
    withholding: { actual: null, setting: 0.3 }, idle: { waitDays: null }, ...over,
});

describe('protocol constants (B159)', () => {
    it('are fixed', () => {
        expect(REVIEW_DATE).toBe('2027-06-07');
        expect(MDE_FACTOR).toBe(2.8);
        expect(MIN_N).toBe(3);
        expect(PRECISION_PCT).toBe(0.5);
        expect(WITHHOLDING_GAP).toBe(0.02);
        expect(IDLE_DAYS_LIMIT).toBe(7);
        expect(REGRET_MAX).toBe(2);
        expect(FOCUS_MIN_BLOCKS).toBe(3);
        expect(PROTOCOL.questions.map((q) => [q.id, q.criterion])).toEqual([
            ['timing', '95% interval inside +/-0.1pp (minimum economic difference)'],
            ['splitVsLump', 'interval entirely below -0.1pp (minimum economic difference) and off-plan fills = 0 and mean regret <= 2'],
            ['focus', '>= 3 finished blocks in each state'],
            ['withholding', 'gap > 2 percentage points'],
            ['idle', '> 7 days'],
            ['limitNet', 'net < 0 over >= 3 cycles'],
        ]);
    });

    it('nothing outside the protocol files writes or exposes them for editing', () => {
        const root = new URL('..', import.meta.url).pathname;
        const files: string[] = [];
        const walk = (d: string) => {
            for (const f of readdirSync(d)) {
                if (f === 'node_modules' || f.startsWith('.')) continue;
                const p = join(d, f);
                if (statSync(p).isDirectory()) walk(p);
                else if (/\.(ts|tsx)$/.test(f)) files.push(p);
            }
        };
        for (const d of ['app', 'components', 'lib']) walk(join(root, d));
        const writers = files.filter((f) => /syncProtocolSnapshot|'reviewProtocol'/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(root.length));
        expect(writers).toEqual(['lib/review/protocol-store.ts']);
        // no server action, form or input touches the protocol
        const actions = files.filter((f) => f.includes('/lib/actions/') && /protocol/i.test(readFileSync(f, 'utf8')));
        expect(actions).toEqual([]);
        const panel = readFileSync(join(root, 'components/review/ProtocolPanel.tsx'), 'utf8');
        expect(panel).not.toMatch(/<(button|input|form|select)\b|use client|onClick/);
    });
});

describe('interval and MDE on the reference cycles (B160)', () => {
    it('timing ÷ B and split vs lump ÷ A match review_results.txt within 1e-6', () => {
        expect(cycles).toHaveLength(11);
        const timing = summarizeSample(cycles.map((c) => ((c.A - c.B) / c.B) * 100));
        const split = summarizeSample(cycles.map((c) => ((c.p1 - c.A) / c.A) * 100));
        for (const [got, want] of [[timing, protocolLine('择时差')], [split, protocolLine('分周 vs 一次')]] as const) {
            expect(got.n).toBe(want.n);
            expect(Math.abs(got.mean! - want.mean)).toBeLessThan(1e-6);
            expect(Math.abs(got.sd! - want.sd)).toBeLessThan(1e-6);
            expect(Math.abs(got.lo! - want.lo)).toBeLessThan(1e-6);
            expect(Math.abs(got.hi! - want.hi)).toBeLessThan(1e-6);
            expect(Math.abs(got.mde! - want.mde)).toBeLessThan(1e-6);
        }
        expect(timing.mean).toBeCloseTo(-0.050496, 6);
        expect(timing.lo).toBeCloseTo(-0.828285, 6);
        expect(timing.hi).toBeCloseTo(0.727293, 6);
        expect(timing.mde).toBeCloseTo(0.977473, 6);
        expect(split.mean).toBeCloseTo(0.03884, 6);
        expect(split.lo).toBeCloseTo(-1.516085, 6);
        expect(split.hi).toBeCloseTo(1.593766, 6);
        expect(split.mde).toBeCloseTo(1.954125, 6);
    });

    it('11 cycles can only tell apart 1–2%: both questions are marked too few', () => {
        const q = evaluateProtocol(base({
            timingPct: cycles.map((c) => ((c.A - c.B) / c.B) * 100),
            splitVsLumpPct: cycles.map((c) => ((c.p1 - c.A) / c.A) * 100),
        }));
        expect(q[0].status).toBe('insufficient');
        expect(q[1].status).toBe('insufficient');
        // six more months of one series by 2027-06-07
        expect(q[0].id === 'timing' && q[0].projectedN).toBe(11 + 5);
    });

    it('t quantiles: the reference table, then the expansion', () => {
        expect(t975(10)).toBe(2.228);
        expect(t975(30)).toBe(2.042);
        expect(t975(40)).toBeCloseTo(2.021, 3);
        expect(t975(120)).toBeCloseTo(1.980, 3);
    });
});

describe('MDE (B161)', () => {
    it('sd 1%, n 6 → 2.8 × 1% ÷ √6 ≈ 1.143%', () => {
        expect(mde(1, 6)).toBeCloseTo(1.1431, 4);
        const xs = [1, -1, 1, -1, 1, -1].map((x) => x * Math.sqrt(5 / 6)); // sd exactly 1
        const s = summarizeSample(xs);
        expect(s.sd).toBeCloseTo(1, 12);
        expect(s.mde).toBeCloseTo(1.1431, 4);
    });

    it('under 3 cycles: too few, no interval and no MDE', () => {
        for (const xs of [[], [0.5], [0.5, -0.2]]) {
            const s = summarizeSample(xs);
            expect(s.enough).toBe(false);
            expect([s.lo, s.hi, s.mde, s.sd]).toEqual([null, null, null, null]);
            expect(evaluateProtocol(base({ timingPct: xs }))[0].status).toBe('insufficient');
        }
    });
});

describe('question 2 needs all three conditions (B162)', () => {
    const below = Array.from({ length: 30 }, (_, i) => -1 + (i % 3) * 0.1); // interval well below 0, narrow
    it('interval below 0, no off-plan fill, regret ≤ 2: the option appears', () => {
        const q = evaluateProtocol(base({ splitVsLumpPct: below }))[1];
        expect(q.id === 'splitVsLump' && q.sample.hi! < 0).toBe(true);
        expect(q.status).toBe('met');
        expect(q.id === 'splitVsLump' && q.option).toBe(true);
    });
    it('one off-plan fill: no option', () => {
        const q = evaluateProtocol(base({ splitVsLumpPct: below, offPlanFills: 1 }))[1];
        expect(q.status).not.toBe('met');
        expect(q.id === 'splitVsLump' && q.option).toBe(false);
    });
    it('regret above 2 or never scored: no option', () => {
        for (const regretMean of [2.5, null]) {
            const q = evaluateProtocol(base({ splitVsLumpPct: below, regretMean }))[1];
            expect(q.id === 'splitVsLump' && q.option).toBe(false);
        }
    });
});

describe('the other questions', () => {
    it('timing: a narrow interval holding 0 meets the criterion', () => {
        const xs = Array.from({ length: 40 }, (_, i) => (i % 2 ? 0.3 : -0.3));
        expect(evaluateProtocol(base({ timingPct: xs }))[0].status).toBe('met');
    });
    it('focus needs three finished blocks each way', () => {
        const side = (blocks: number) => ({ blocks, offPlanFills: 0, pageViews: 10, regretMean: 1 });
        expect(evaluateProtocol(base({ focus: { on: side(3), off: side(2) } }))[2].status).toBe('insufficient');
        expect(evaluateProtocol(base({ focus: { on: side(3), off: side(3) } }))[2].status).toBe('met');
    });
    it('withholding: more than 2 points from the setting', () => {
        expect(evaluateProtocol(base({ withholding: { actual: 0.32, setting: 0.3 } }))[3].status).toBe('running');
        expect(evaluateProtocol(base({ withholding: { actual: 0, setting: 0.3 } }))[3].status).toBe('met');
        expect(evaluateProtocol(base())[3].status).toBe('insufficient');
    });
    it('idle: over 7 days', () => {
        expect(evaluateProtocol(base({ idle: { waitDays: 7 } }))[4].status).toBe('running');
        expect(evaluateProtocol(base({ idle: { waitDays: 7.5 } }))[4].status).toBe('met');
    });
    it('cycles until the review date', () => {
        expect(cyclesUntilReview('2026-12-10')).toBe(5);
        expect(cyclesUntilReview('2026-12-07')).toBe(6);
        expect(cyclesUntilReview('2027-06-07')).toBe(0);
    });
    it('snapshot keys ignore property order', () => {
        expect(protocolKey({ a: 1, b: [{ x: 1, y: 2 }] })).toBe(protocolKey({ b: [{ y: 2, x: 1 }], a: 1 }));
    });
});
