import { readFileSync } from 'node:fs';
import * as React from 'react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/actions/policy.actions', () => ({ checkPolicyEtf: vi.fn(), proposePolicy: vi.fn() }));

import OrderNotes from '@/components/calculator/OrderNotes';
import PolicyCard from '@/components/profile/PolicyCard';
import { DEFAULT_POLICY, type PolicyVersion } from '@/lib/policy';

const zh = JSON.parse(readFileSync('messages/zh.json', 'utf8'));
const src = readFileSync('components/calculator/Calculator.tsx', 'utf8');
const render = (node: React.ReactNode) => renderToString(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{node}</NextIntlClientProvider>);

describe('order screen (R22)', () => {
    // R52 changed B60's order on /plan: the boundary-week choice now sits right after the steps (it decides how much this
    // week buys); on Overview (compact, no steps) it stays after the order.
    it('first screen: steps, the boundary choice (/plan) or the order then the boundary choice (Overview), then one notes card (B60, R52)', () => {
        const at = (needle: string) => { const i = src.indexOf(needle); expect(i, needle).toBeGreaterThan(-1); return i; };
        const steps = at("aria-label={t('stepsLabel')}");
        const planBoundary = at('{!compact && boundaryRow}');
        const order = at('<section className="hatch">');
        const overviewBoundary = at('{compact && boundaryRow}');
        const notes = at('<OrderNotes lines={notes}');
        expect(steps).toBeLessThan(planBoundary);
        expect(planBoundary).toBeLessThan(order);
        expect(order).toBeLessThan(overviewBoundary);
        expect(overviewBoundary).toBeLessThan(notes);
        // no explanation card of its own inside the order section any more
        const section = src.slice(order, src.indexOf('</section>', order));
        for (const key of ['ladderSweep', 'ladderMerged', 'ladderFallback', 'liveFills', 'baseRates', 'underweight', 'exposure']) expect(section).not.toContain(`t('${key}'`);
    });

    it('the notes card: one line each, in the given order, live price neutral; nothing to say, no card', () => {
        const html = render(<OrderNotes label="说明" lines={[
            { key: 'live', text: '现价 $10.00' },
            { key: 'baseRates', text: '基准概率' },
            { key: 'exposure', text: '个股占比', tone: 'down' },
        ]} />);
        const keys = [...html.matchAll(/data-note="([^"]+)"/g)].map((m) => m[1]);
        expect(keys).toEqual(['live', 'baseRates', 'exposure']);
        expect(html).toMatch(/data-note="live" class="">/);
        expect(render(<OrderNotes label="说明" lines={[]} />)).toBe('');
    });

    it('the regret question shows only after step 3, inside the steps card (B61; G6 C-19: after linking)', () => {
        expect(src.match(/regretAsk/g)).toHaveLength(1);
        expect(src).toMatch(/\{guide\?\.filled && regret && !ticketPending && \(/);
        const steps = src.indexOf("aria-label={t('stepsLabel')}");
        expect(src.indexOf('regretAsk')).toBeGreaterThan(steps);
        expect(src.indexOf('regretAsk')).toBeLessThan(src.indexOf('<section className="hatch">'));
    });

    it('policy card: no reason box or save button without a change (B62)', () => {
        const v: PolicyVersion = { version: 1, settings: DEFAULT_POLICY, reason: 'start', createdAt: '2026-11-01T00:00:00Z', effectiveAt: '2026-11-01T00:00:00Z' };
        const html = render(<PolicyCard state={{ versions: [v], current: v, pending: [] }} />);
        expect(html).not.toContain('<textarea');
        expect(html).not.toContain('type="submit"');
        // the card itself is there, with the version in force
        expect(html).toContain('QQQI');
    });
});
