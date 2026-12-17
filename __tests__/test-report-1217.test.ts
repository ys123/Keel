// 2026-12-17 test report: N-1 (ladder labels / merge text) and N-3 (no default rules before the policy is read).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ladderFor, legPercent, LADDER_WEIGHTS } from '@/lib/order-calc';
import { rulesLineState } from '@/lib/rules-line';

describe('N-1 · floor ladder 50/30/20 in cents', () => {
    // 604.22 this month, 5 buys → buy 3 = 12084 cents; reference close 47.52, markup 1.4%
    const C = 12084, P = 4752, mk = 0.014;
    it('the three legs split C exactly before any merge', () => {
        const cs = [Math.floor(C * LADDER_WEIGHTS[0]), Math.floor(C * LADDER_WEIGHTS[1])];
        cs.push(C - cs[0] - cs[1]);
        expect(cs).toEqual([6042, 3625, 2417]);
        expect(cs.reduce((a, b) => a + b, 0)).toBe(C);
    });
    it('leg 3 (0.51 share) merges into leg 2; the money still adds up to C', () => {
        const l = ladderFor(C, P, 'frac', mk);
        expect(l.fallback).toBe(false);
        expect(l.legs.map((o) => [o.leg, o.C, o.ok && o.mode === 'frac' ? o.qh : null, o.ok ? o.L : null, o.merged])).toEqual([
            [1, 6042, 125, 4818, []],
            [2, 6042, 128, 4704, [3]],
        ]);
        expect(l.legs.reduce((a, o) => a + o.C, 0)).toBe(C);
    });
    it('labels show the share a leg really carries', () => {
        const l = ladderFor(C, P, 'frac', mk);
        expect(l.legs.map(legPercent)).toEqual([50, 50]);
        expect(legPercent({ leg: 2 })).toBe(30);
        expect(legPercent({ leg: 3 })).toBe(20);
    });
    it('three full legs: nothing merged, 50/30/20', () => {
        const l = ladderFor(100000, P, 'frac', mk);
        expect(l.legs.map((o) => [o.leg, o.merged])).toEqual([[1, []], [2, []], [3, []]]);
        expect(l.legs.map(legPercent)).toEqual([50, 30, 20]);
    });
    it('legs 2 and 3 both under 1 share → one order carrying both', () => {
        const l = ladderFor(10000, P, 'frac', mk);   // 30.00 @ 47.04 and 20.00 @ 46.56 are under 1 share each, 50.00 together is 1.06
        // 50.00 at leg 2 is >= 1 share, so leg 3 merges into leg 2 only
        expect(l.legs.map((o) => [o.leg, o.merged])).toEqual([[1, []], [2, [3]]]);
        const small = ladderFor(9000, P, 'frac', mk); // 27+18 = 45.00 < 47.04 → both into leg 1
        expect(small.fallback).toBe(false);
        expect(small.legs.map((o) => [o.leg, o.C, o.merged])).toEqual([[1, 9000, [2, 3]]]);
        expect(legPercent(small.legs[0])).toBe(100);
    });
    it('the merge note names the legs and is only shown where a merge happened', () => {
        const src = readFileSync('components/calculator/Calculator.tsx', 'utf8');
        expect(src).not.toMatch(/orders\.length < 3 \? \{ key: 'ladderMerged'/);
        const zh = JSON.parse(readFileSync('messages/zh.json', 'utf8')).Calculator;
        expect(zh.ladderMerged).toContain('{from}');
        expect(zh.ladderMerged).toContain('{into}');
        expect(zh.ladderMerged).not.toContain('上一档');
    });
});

describe('N-3 · rules line before the policy is read', () => {
    it('loading, failed, none saved, saved', () => {
        expect(rulesLineState(undefined, false)).toBe('loading');
        expect(rulesLineState(undefined, true)).toBe('failed');
        expect(rulesLineState({ current: { version: 1 } }, true)).toBe('failed');
        expect(rulesLineState(null, false)).toBe('default');
        expect(rulesLineState({ current: null }, false)).toBe('default');
        expect(rulesLineState({ current: { version: 1 } }, false)).toBe('policy');
    });
    it('the calculator renders the rules only for default / policy, and reads the policy at once', () => {
        const src = readFileSync('components/calculator/Calculator.tsx', 'utf8');
        expect(src).toContain("rulesState === 'loading' ? t('policyLoading') : rulesState === 'failed' ? t('policyFailedRules') : t('rulesLine'");
        expect(src).not.toMatch(/if \(synced\) loadPolicy\(\)/);
        expect(src).toMatch(/policyReady \? basketOf\(inForce\) : \[\]/);
    });
});
