import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';

let current = new Headers();
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/headers', () => ({ headers: async () => current, cookies: async () => ({ set: vi.fn() }) }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
vi.mock('@/lib/nodemailer/reset-password', () => ({ sendPasswordResetEmail: vi.fn() }));
vi.mock('@/i18n/locale', () => ({ resolveLocale: async () => 'en' }));
vi.mock('@/lib/market/finnhub-client', () => ({
    FINNHUB_BASE_URL: 'https://market.invalid',
    hasFinnhubKey: vi.fn(async () => true),
    fetchJSON: vi.fn(async () => ({ result: [{ symbol: 'SCHD', description: 'Sample' }] })),
}));

import { auth, getSession } from '@/lib/better-auth/auth';
import { POST as login } from '@/app/api/auth/[...all]/route';
import { signInWithEmail, signUpWithEmail, requestPasswordResetEmail } from '@/lib/actions/auth.actions';
import { isRateLimited } from '@/lib/rate-limit';
import { fetchOrderQuote } from '@/lib/actions/calculator.actions';
import { searchStocksForPalette } from '@/lib/actions/search.actions';
import { fetchJSON, hasFinnhubKey } from '@/lib/market/finnhub-client';
import { POST as watch } from '@/app/api/behavior/watch-session/route';
import { POST as event } from '@/app/api/behavior/event/route';
import { recordPageView } from '@/lib/actions/behavior.actions';

const base = 'http://localhost:3000';
const account = { email: 'fixture@example.invalid', password: randomBytes(18).toString('hex') };
const events = () => mongoose.connection.collection('behavior_events');
const request = (path: string, body: object, origin = base) => new NextRequest(base + path, {
    method: 'POST', headers: { origin, host: 'localhost:3000', 'content-type': 'application/json' },
    body: JSON.stringify(body),
});
async function register() {
    const response = await auth.api.signUpEmail({ body: { ...account, name: 'Fixture' }, asResponse: true });
    expect(response.status).toBe(200);
    current = new Headers({ cookie: response.headers.getSetCookie().map(v => v.split(';')[0]).join('; ') });
    const user = (await getSession())?.user;
    expect(user?.id).toBeTruthy();
    return user!.id;
}
beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_URL', base);
    vi.stubEnv('BETTER_AUTH_SECRET', randomBytes(32).toString('hex'));
    vi.stubEnv('DISABLE_SIGNUP', 'false');
    await startMemoryDb();
}, 120_000);
afterAll(async () => {
    await stopMemoryDb();
    vi.unstubAllEnvs();
});
beforeEach(async () => {
    current = new Headers();
    vi.clearAllMocks();
    await clearMemoryDb();
});

it('counts a successful UI login once and shares the account budget with the HTTP handler', async () => {
    await register();
    current = new Headers();
    await isRateLimited('sign-in:email:' + account.email, 10, 600, 9);
    expect(await signInWithEmail(account)).toEqual({ success: true });
    const blocked = await login(request('/api/auth/sign-in/email', { ...account, email: account.email.toUpperCase() }));
    expect(blocked.status).toBe(429);
    expect(await signInWithEmail(account)).toEqual({ success: false, error: 'tooManyAttempts' });
    expect(await mongoose.connection.collection<{_id: string; count: number}>('rate_limits')
        .findOne({ _id: 'sign-in:email:' + account.email })).toMatchObject({ count: 12 });
}, 30_000);

it('enforces the instance budget before any account-specific work', async () => {
    await isRateLimited('sign-in:instance', 200, 600, 200);
    expect((await login(request('/api/auth/sign-in/email', account))).status).toBe(429);
    expect(await mongoose.connection.collection('rate_limits').countDocuments()).toBe(1);
});

it('blocks anonymous and invalid sessions before using credentials or calling the provider', async () => {
    for (const cookie of ['', 'better-auth.session_token=invalid']) {
        current = new Headers({ cookie });
        expect(await searchStocksForPalette('SCHD')).toEqual({ ok: false, reason: 'signed_out' });
    }
    await expect(fetchOrderQuote('SCHD')).rejects.toThrow('Unauthorized');
    expect(hasFinnhubKey).not.toHaveBeenCalled();
    expect(fetchJSON).not.toHaveBeenCalled();
    const source = readFileSync('lib/actions/finnhub.actions.ts', 'utf8');
    expect(source).toContain("import 'server-only'");
    expect(source).not.toMatch(/['"]use server['"]/);
});

it('validates and limits order quotes before calling the provider', async () => {
    const id = await register();
    expect(await fetchOrderQuote('')).toBeNull();
    vi.mocked(fetchJSON).mockResolvedValueOnce({ c: 20, t: 123 });
    expect(await fetchOrderQuote('schd')).toEqual({ c: 20, t: 123 });
    await isRateLimited('order-quote:user:' + id, 60, 60, 59);
    expect(await fetchOrderQuote('SCHD')).toBeNull();
    expect(fetchJSON).toHaveBeenCalledTimes(1);
}, 30_000);

it.each(['user', 'instance'])('checks query size and the %s search budget before calling upstream', async scope => {
    const id = await register();
    expect(await searchStocksForPalette('a'.repeat(65))).toEqual({ ok: false, reason: 'failed' });
    expect(await searchStocksForPalette('SCHD')).toMatchObject({ ok: true, stocks: [{ symbol: 'SCHD' }] });
    if (scope === 'user') await isRateLimited('search:user:' + id, 60, 60, 59);
    else await isRateLimited('search:instance', 300, 60, 299);
    expect(await searchStocksForPalette('SCHD')).toEqual({ ok: false, reason: 'failed' });
    expect(fetchJSON).toHaveBeenCalledTimes(1);
}, 30_000);

it('allows same-origin beacons, then prevents writes and provider calls after sign-out even with cached reads', async () => {
    const id = await register();
    const sendWatch = (origin?: string) => watch(request('/api/behavior/watch-session',
        { path: '/market', startedAt: Date.now() - 5000, seconds: 5 }, origin));
    const sendEvent = (origin?: string) => event(request('/api/behavior/event',
        { type: 'page_view', path: '/market' }, origin));
    for (const send of [sendWatch, sendEvent]) {
        expect((await send('https://elsewhere.invalid')).status).toBe(403);
        expect((await send()).status).toBe(204);
    }
    expect(await events().countDocuments({ userId: id })).toBe(2);
    await auth.api.signOut({ headers: current });
    expect((await getSession())?.user.id).toBe(id);
    expect((await sendWatch()).status).toBe(401);
    expect((await sendEvent()).status).toBe(401);
    await recordPageView('/dashboard');
    expect(await events().countDocuments()).toBe(2);
    expect(await searchStocksForPalette('SCHD')).toEqual({ ok: false, reason: 'signed_out' });
    expect(fetchJSON).not.toHaveBeenCalled();
}, 30_000);

it('shares one registration budget across the UI and HTTP', async () => {
    await isRateLimited('sign-up:email:' + account.email, 3, 3600, 2);
    expect(await signUpWithEmail({ ...account, fullName: 'Fixture' })).toMatchObject({ success: true });
    const response = await login(request('/api/auth/sign-up/email', { ...account, name: 'Fixture' }));
    expect(response.status).toBe(429);
    expect(await signUpWithEmail({ ...account, fullName: 'Fixture' })).toMatchObject({ error: 'tooManyAttempts' });
});

it('enforces the same reset budget on both entry points', async () => {
    vi.stubEnv('NODEMAILER_EMAIL', 'test@example.invalid');
    vi.stubEnv('NODEMAILER_PASSWORD', 'fixture');
    await isRateLimited('reset:email:' + account.email, 3, 3600, 3);
    expect((await login(request('/api/auth/request-password-reset', { email: account.email }))).status).toBe(429);
    expect(await requestPasswordResetEmail(account)).toMatchObject({ error: 'tooManyAttempts' });
});
