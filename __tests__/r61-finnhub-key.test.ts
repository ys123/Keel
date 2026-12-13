import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

// R61 (B226-B228): a Finnhub key saved in Profile, its priority over .env, and the owner's key for calls with no session.

const PASSWORD = 'correct horse battery';
const FINNHUB_USER_KEY = 'finnhub-user-key-0123456789abcd';

const h = vi.hoisted(() => {
    const rows = new Map<string, Record<string, unknown>>();
    const id = (q: { userId: string; provider: string }) => `${q.userId}:${q.provider}`;
    return {
        rows,
        state: { userId: 'user-a' as string | null, accounts: ['credential'], limited: false, owner: 'owner-1' },
        model: {
            findOne: (q: { userId: string; provider: string }) => ({ lean: async () => rows.get(id(q)) ?? null }),
            updateOne: vi.fn(async (q: { userId: string; provider: string }, update: { $set?: object; $unset?: Record<string, 1> }, opts?: { upsert?: boolean }) => {
                if (!rows.has(id(q)) && !opts?.upsert) return { matchedCount: 0 };
                const next: Record<string, unknown> = { ...(rows.get(id(q)) ?? { ...q, createdAt: new Date() }), ...update.$set, updatedAt: new Date() };
                for (const field of Object.keys(update.$unset ?? {})) delete next[field];
                rows.set(id(q), next);
                return { matchedCount: 1 };
            }),
            deleteOne: vi.fn(async (q: { userId: string; provider: string }) => { rows.delete(id(q)); }),
        },
    };
});

vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/database/mongoose', () => ({ connectToDatabase: vi.fn(async () => ({ connection: {} })), isWorkersRuntime: () => false }));
vi.mock('@/database/models/user-secret.model', () => ({ USER_SECRET_PROVIDERS: ['tiingo', 'alphavantage', 'finnhub'], userSecretModel: () => h.model }));
const audit = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/audit', () => ({ recordAudit: audit }));
vi.mock('@/lib/rate-limit', () => ({ isRateLimited: vi.fn(async () => h.state.limited) }));
vi.mock('@/lib/better-auth/auth', () => {
    const requireUserId = async () => {
        if (!h.state.userId) throw new Error('Unauthorized');
        return h.state.userId;
    };
    return {
        requireUserId,
        requireUserIdForRead: requireUserId,
        getSession: async () => (h.state.userId ? { user: { id: h.state.userId } } : null),
        auth: {
            api: {
                verifyPassword: vi.fn(async ({ body }: { body: { password: string } }) => {
                    if (body.password !== PASSWORD) throw new Error('Invalid password');
                    return { status: true };
                }),
                listUserAccounts: vi.fn(async () => h.state.accounts.map((providerId) => ({ providerId }))),
            },
        },
    };
});

vi.mock('@/lib/market/provider-health', () => ({ markFailure: vi.fn(), markSuccess: vi.fn() }));
vi.mock('@/lib/secrets/api-keys', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/secrets/api-keys')>()),
    ownerUserId: async () => h.state.owner,
}));

import { deleteApiKey, getApiKeyStatus, saveApiKey } from '@/lib/actions/api-keys.actions';
import { finnhubKeysFor, forgetFinnhubKeys, getFinnhubKeys } from '@/lib/secrets/finnhub-keys';
import { request } from '@/lib/market/finnhub-client';

let fetchSpy: MockInstance<typeof fetch>;

beforeEach(() => {
    process.env.SECRETS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    h.rows.clear();
    h.state.userId = 'user-a';
    h.state.owner = 'owner-1';
    h.state.limited = false;
    forgetFinnhubKeys();
    fetchSpy = vi.spyOn(global, 'fetch');
    fetchSpy.mockImplementation(async () => new Response('{"c":1}', { status: 200 }));
});
afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.SECRETS_ENCRYPTION_KEY;
    delete process.env.FINNHUB_API_KEY;
    delete process.env.FINNHUB_API_KEYS;
});

describe('Finnhub key saved in Profile (B226)', () => {
    it('needs the password', async () => {
        expect(await saveApiKey({ provider: 'finnhub', apiKey: FINNHUB_USER_KEY, currentPassword: 'wrong' })).toEqual({ ok: false, error: 'wrong-password' });
        expect(h.rows.size).toBe(0);
    });
    it('probes /quote?symbol=AAPL with the key in a header, stores it encrypted, reports source user + last4', async () => {
        const r = await saveApiKey({ provider: 'finnhub', apiKey: FINNHUB_USER_KEY, currentPassword: PASSWORD });
        expect(r).toMatchObject({ ok: true, checked: true });
        const [url, init] = fetchSpy.mock.calls[0];
        expect(String(url)).toBe('https://finnhub.io/api/v1/quote?symbol=AAPL');
        expect((init?.headers as Record<string, string>)['X-Finnhub-Token']).toBe(FINNHUB_USER_KEY);
        const row = h.rows.get('user-a:finnhub')!;
        expect(row.ciphertext).toBeTruthy();
        expect(JSON.stringify(row)).not.toContain(FINNHUB_USER_KEY);
        const status = await getApiKeyStatus();
        expect(status.providers.find((p) => p.provider === 'finnhub')).toMatchObject({ source: 'user', last4: 'abcd' });
        expect(JSON.stringify(status)).not.toContain(FINNHUB_USER_KEY);
    });
    it('401 from Finnhub refuses the key', async () => {
        fetchSpy.mockImplementation(async () => new Response('{}', { status: 401 }));
        expect(await saveApiKey({ provider: 'finnhub', apiKey: FINNHUB_USER_KEY, currentPassword: PASSWORD })).toMatchObject({ ok: false, error: 'rejected', status: 401 });
    });
});

describe('Finnhub key priority (B227)', () => {
    it('user key → .env → none', async () => {
        process.env.FINNHUB_API_KEYS = 'env-a, env-b';
        expect(await getFinnhubKeys()).toEqual(['env-a', 'env-b']);
        await saveApiKey({ provider: 'finnhub', apiKey: FINNHUB_USER_KEY, currentPassword: PASSWORD });
        expect(await getFinnhubKeys()).toEqual([FINNHUB_USER_KEY]); // saving cleared the remembered list
        // A request carries the user's key
        fetchSpy.mockClear();
        await request('https://finnhub.io/api/v1/quote?symbol=MSFT');
        expect((fetchSpy.mock.calls[0][1]?.headers as Record<string, string>)['X-Finnhub-Token']).toBe(FINNHUB_USER_KEY);
        await deleteApiKey({ provider: 'finnhub', currentPassword: PASSWORD });
        expect(await getFinnhubKeys()).toEqual(['env-a', 'env-b']);
        delete process.env.FINNHUB_API_KEYS;
        forgetFinnhubKeys();
        expect(await getFinnhubKeys()).toEqual([]);
        await expect(request('https://finnhub.io/api/v1/quote?symbol=NVDA')).rejects.toThrow(/No Finnhub API key configured/);
    });
    it('the status says server when only .env has one', async () => {
        process.env.FINNHUB_API_KEY = 'env-only-key';
        const status = await getApiKeyStatus();
        expect(status.providers.find((p) => p.provider === 'finnhub')).toEqual({ provider: 'finnhub', source: 'server' });
    });
});

describe('Finnhub calls with no session (B228)', () => {
    it("use the owner's saved key, else .env", async () => {
        process.env.FINNHUB_API_KEY = 'env-key';
        expect(await finnhubKeysFor(null)).toEqual(['env-key']);
        h.state.userId = 'owner-1';
        await saveApiKey({ provider: 'finnhub', apiKey: FINNHUB_USER_KEY, currentPassword: PASSWORD });
        expect(await finnhubKeysFor(null)).toEqual([FINNHUB_USER_KEY]);
        // Another account's key is never used for a background call
        h.state.owner = 'someone-else';
        forgetFinnhubKeys();
        expect(await finnhubKeysFor(null)).toEqual(['env-key']);
    });
});
