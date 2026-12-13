import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/actions/api-keys.actions', () => ({
    checkTiingoConnection: vi.fn(), deleteApiKey: vi.fn(), saveApiKey: vi.fn(), setTiingoPlan: vi.fn(), testApiKey: vi.fn(),
}));

import ApiKeysCard from '@/components/profile/ApiKeysCard';
import type { ApiKeyStatus } from '@/lib/actions/api-keys.actions';
import { parseTiingoPlan, tiingoLimits } from '@/lib/tiingo-plan';
import { pickStored } from '@/lib/market/daily-bars';

const render = (tiingo: ApiKeyStatus['providers'][number]) => renderToString(
    <NextIntlClientProvider locale="zh" messages={zh}>
        <ApiKeysCard status={{ providers: [tiingo, { provider: 'alphavantage', source: 'none' }, { provider: 'finnhub', source: 'none' }], canSave: true }} />
    </NextIntlClientProvider>,
);

describe('Tiingo plan (Starter / Power)', () => {
    it('reads anything unknown as Starter and keeps Power under Tiingo\'s published limits', () => {
        expect(parseTiingoPlan(undefined)).toBe('starter');
        expect(parseTiingoPlan(' POWER ')).toBe('power');
        expect(parseTiingoPlan('pro')).toBe('starter');
        expect(tiingoLimits('starter')).toMatchObject({ hourly: 40, daily: 200, maxStored: 30 });
        const power = tiingoLimits('power');
        expect(power.hourly).toBeLessThan(10_000);
        expect(power.daily).toBeLessThan(100_000);
        expect(power.maxStored).toBe(2_000);
    });

    it('caps the stored set by plan', () => {
        const many = Array.from({ length: 80 }, (_, i) => `W${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`);
        const none = { held: [], basket: [], storedBefore: [] };
        expect(pickStored('starter', { ...none, watched: many }).stored.size).toBe(30);
        expect(pickStored('power', { ...none, watched: many }).stored.size).toBe(80);
    });

    it('shows the plan switch for a saved key, and the .env plan read-only for the server key', () => {
        const saved = render({ provider: 'tiingo', source: 'user', last4: 'abcd', plan: 'power', planSource: 'user' });
        expect(saved).toContain('套餐');
        expect(saved).toMatch(/aria-checked="true"[^>]*>Power</);
        expect(saved).toContain('8,000');
        expect(saved).not.toContain('TIINGO_PLAN');

        const server = render({ provider: 'tiingo', source: 'server', plan: 'starter', planSource: 'server' });
        expect(server).toContain('TIINGO_PLAN');
        expect(server).toMatch(/aria-checked="true"[^>]*>Starter（免费）</);
        expect(server.match(/role="radio"[^>]*disabled=""/g)).toHaveLength(2);
    });
});
