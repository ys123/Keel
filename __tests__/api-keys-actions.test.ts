import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const PASSWORD = 'correct horse battery';
const USER_KEY = 'tiingo-user-key-0123456789';

const h = vi.hoisted(() => {
    const rows = new Map<string, Record<string, unknown>>();
    const id = (q: { userId: string; provider: string }) => `${q.userId}:${q.provider}`;
    return {
        rows,
        state: { userId: 'user-a' as string | null, accounts: ['credential'], limited: false },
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

import { deleteApiKey, getApiKeyStatus, saveApiKey, setTiingoPlan, testApiKey } from '@/lib/actions/api-keys.actions';

let fetchSpy: MockInstance<typeof fetch>;
const respond = (status: number) => fetchSpy.mockResolvedValue(new Response('{"stocks":[]}', { status }));

beforeEach(() => {
    process.env.SECRETS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    h.rows.clear();
    h.state.userId = 'user-a';
    h.state.accounts = ['credential'];
    h.state.limited = false;
    h.model.updateOne.mockClear();
    h.model.deleteOne.mockClear();
    fetchSpy = vi.spyOn(global, 'fetch');
    respond(200);
});

afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.SECRETS_ENCRYPTION_KEY;
    delete process.env.TIINGO_API_KEY;
    delete process.env.ALPHA_VANTAGE_API_KEY;
    delete process.env.FINNHUB_API_KEY;
    delete process.env.TIINGO_PLAN;
});

describe('setTiingoPlan', () => {
    const tiingoRow = async () => (await getApiKeyStatus()).providers.find((p) => p.provider === 'tiingo');

    it('marks the saved key Power and keeps it when the key is replaced', async () => {
        await saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD });
        expect(await tiingoRow()).toMatchObject({ source: 'user', plan: 'starter', planSource: 'user' });
        await expect(setTiingoPlan('power')).resolves.toEqual({ ok: true, plan: 'power' });
        expect(await tiingoRow()).toMatchObject({ plan: 'power', planSource: 'user' });
        await saveApiKey({ provider: 'tiingo', apiKey: `${USER_KEY}x`, currentPassword: PASSWORD });
        expect(await tiingoRow()).toMatchObject({ plan: 'power' });
    });

    it("can't raise the server key's plan; TIINGO_PLAN in .env sets it", async () => {
        process.env.TIINGO_API_KEY = 'server-key-0123456789';
        expect(await tiingoRow()).toMatchObject({ source: 'server', plan: 'starter', planSource: 'server' });
        await expect(setTiingoPlan('power')).resolves.toEqual({ ok: false, error: 'no-key' });
        expect(h.rows.size).toBe(0);
        process.env.TIINGO_PLAN = 'Power';
        expect(await tiingoRow()).toMatchObject({ plan: 'power', planSource: 'server' });
    });

    it('refuses an unknown plan, a signed-out caller and the rate limit', async () => {
        await saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD });
        await expect(setTiingoPlan('enterprise' as never)).resolves.toEqual({ ok: false, error: 'failed' });
        h.state.limited = true;
        await expect(setTiingoPlan('power')).resolves.toEqual({ ok: false, error: 'rate-limited' });
        h.state.userId = null;
        await expect(setTiingoPlan('power')).resolves.toEqual({ ok: false, error: 'unauthorized' });
    });
});

describe('saveApiKey', () => {
    it('refuses a signed-out caller', async () => {
        h.state.userId = null;
        await expect(saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD })).resolves.toEqual({ ok: false, error: 'unauthorized' });
        await expect(getApiKeyStatus()).rejects.toThrow('Unauthorized');
        expect(h.model.updateOne).not.toHaveBeenCalled();
    });

    it('writes nothing when the password is wrong', async () => {
        await expect(saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: 'nope' })).resolves.toEqual({ ok: false, error: 'wrong-password' });
        expect(h.model.updateOne).not.toHaveBeenCalled();
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('refuses an unknown provider', async () => {
        await expect(saveApiKey({ provider: 'adanos' as never, apiKey: USER_KEY, currentPassword: PASSWORD })).resolves.toEqual({ ok: false, error: 'bad-provider' });
        expect(h.model.updateOne).not.toHaveBeenCalled();
    });

    it('ignores a userId sent by the browser', async () => {
        await saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD, userId: 'victim' } as never);
        expect([...h.rows.keys()]).toEqual(['user-a:tiingo']);
    });

    it('stores only ciphertext, IV, tag and the last four characters', async () => {
        await expect(saveApiKey({ provider: 'tiingo', apiKey: `  ${USER_KEY} `, currentPassword: PASSWORD })).resolves.toMatchObject({ ok: true, checked: true });
        const row = h.rows.get('user-a:tiingo')!;
        expect(Object.keys(row).sort()).toEqual(['authTag', 'ciphertext', 'createdAt', 'iv', 'keyVersion', 'last4', 'provider', 'updatedAt', 'userId']);
        expect(row.last4).toBe('6789');
        expect(JSON.stringify(row)).not.toContain(USER_KEY);
        const [, init] = fetchSpy.mock.calls[0];
        expect((init?.headers as Record<string, string>).Authorization).toBe(`Token ${USER_KEY}`);
        expect(String(fetchSpy.mock.calls[0][0])).not.toContain(USER_KEY);
    });

    it('keeps no last four for a short key', async () => {
        await saveApiKey({ provider: 'alphavantage', apiKey: 'short-key-1', currentPassword: PASSWORD });
        expect(h.rows.get('user-a:alphavantage')).not.toHaveProperty('last4');
    });

    it('rejects a malformed key', async () => {
        for (const apiKey of ['short', 'has a space inside', 'x'.repeat(257), 'ключ-ключ-ключ']) {
            await expect(saveApiKey({ provider: 'tiingo', apiKey, currentPassword: PASSWORD })).resolves.toEqual({ ok: false, error: 'bad-format' });
        }
        expect(h.model.updateOne).not.toHaveBeenCalled();
    });

    it('does not save a key the provider rejects', async () => {
        respond(401);
        await expect(saveApiKey({ provider: 'alphavantage', apiKey: USER_KEY, currentPassword: PASSWORD })).resolves.toEqual({ ok: false, error: 'rejected', status: 401 });
        expect(h.rows.size).toBe(0);
    });

    it('saves anyway, unchecked, when the provider is down or out of quota', async () => {
        for (const status of [429, 503]) {
            respond(status);
            await expect(saveApiKey({ provider: 'alphavantage', apiKey: USER_KEY, currentPassword: PASSWORD })).resolves.toEqual({ ok: true, checked: false, status });
        }
        fetchSpy.mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
        await expect(saveApiKey({ provider: 'alphavantage', apiKey: USER_KEY, currentPassword: PASSWORD })).resolves.toMatchObject({ ok: true, checked: false });
        expect(h.rows.has('user-a:alphavantage')).toBe(true);
    });

    it('stops at the rate limit', async () => {
        h.state.limited = true;
        await expect(saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD })).resolves.toEqual({ ok: false, error: 'rate-limited' });
        expect(h.model.updateOne).not.toHaveBeenCalled();
    });

    it('refuses to save without a master key', async () => {
        delete process.env.SECRETS_ENCRYPTION_KEY;
        await expect(saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD })).resolves.toEqual({ ok: false, error: 'no-master-key' });
    });
});

describe('getApiKeyStatus', () => {
    it('reports sources without returning any key or ciphertext', async () => {
        process.env.ALPHA_VANTAGE_API_KEY = 'server-alphavantage-key-xyz';
        process.env.FINNHUB_API_KEY = 'finnhub-key';
        await saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD });
        const status = await getApiKeyStatus();
        expect(status).toMatchObject({
            providers: [
                { provider: 'tiingo', source: 'user', last4: '6789' },
                { provider: 'alphavantage', source: 'server' },
                { provider: 'finnhub', source: 'server' },
            ],
            canSave: true,
        });
        const json = JSON.stringify(status);
        const row = h.rows.get('user-a:tiingo')!;
        for (const secret of [USER_KEY, 'server-alphavantage-key-xyz', 'finnhub-key', row.ciphertext, row.iv, row.authTag]) {
            expect(json).not.toContain(secret as string);
        }
    });

    it('says why keys cannot be saved', async () => {
        h.state.accounts = ['github'];
        await expect(getApiKeyStatus()).resolves.toMatchObject({ canSave: false, cannotSaveReason: 'no-password' });
        delete process.env.SECRETS_ENCRYPTION_KEY;
        await expect(getApiKeyStatus()).resolves.toMatchObject({ canSave: false, cannotSaveReason: 'no-master-key', providers: [{ source: 'none' }, { source: 'none' }, { source: 'none' }] });
    });

    it('marks a saved key that no longer decrypts', async () => {
        await saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD });
        process.env.SECRETS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        await expect(getApiKeyStatus()).resolves.toMatchObject({ providers: [{ provider: 'tiingo', source: 'user-unreadable' }, { source: 'none' }, { provider: 'finnhub', source: 'none' }] });
    });

    it("never shows one user another user's key", async () => {
        await saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD });
        h.state.userId = 'user-b';
        await expect(getApiKeyStatus()).resolves.toMatchObject({ providers: [{ provider: 'tiingo', source: 'none' }, { source: 'none' }, { provider: 'finnhub', source: 'none' }] });
    });
});

describe('deleteApiKey', () => {
    it('needs the password', async () => {
        await saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD });
        await expect(deleteApiKey({ provider: 'tiingo', currentPassword: 'nope' })).resolves.toEqual({ ok: false, error: 'wrong-password' });
        expect(h.rows.has('user-a:tiingo')).toBe(true);
        await expect(deleteApiKey({ provider: 'tiingo', currentPassword: PASSWORD })).resolves.toEqual({ ok: true });
        expect(h.rows.has('user-a:tiingo')).toBe(false);
        // R35: one record per attempt, with the tail only
        expect(audit).toHaveBeenCalledWith('user-a', 'tiingo', 'delete', 'wrong-password');
        expect(audit).toHaveBeenCalledWith('user-a', 'tiingo', 'delete', 'ok', USER_KEY.slice(-4));
        expect(JSON.stringify(audit.mock.calls)).not.toContain(USER_KEY);
    });

    it("only removes the caller's own key", async () => {
        await saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD });
        h.state.userId = 'user-b';
        await deleteApiKey({ provider: 'tiingo', currentPassword: PASSWORD, userId: 'user-a' } as never);
        expect(h.model.deleteOne).toHaveBeenCalledWith({ userId: 'user-b', provider: 'tiingo' });
        expect(h.rows.has('user-a:tiingo')).toBe(true);
    });
});

describe('testApiKey', () => {
    it("tests the user's key, else the server key, and reports only the result", async () => {
        process.env.TIINGO_API_KEY = 'server-tiingo-key-1';
        await expect(testApiKey('tiingo')).resolves.toEqual({ ok: true, result: 'ok', status: 200 });
        expect((fetchSpy.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe('Token server-tiingo-key-1');

        await saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD });
        respond(403);
        await expect(testApiKey('tiingo')).resolves.toEqual({ ok: true, result: 'invalid', status: 403 });
        expect((fetchSpy.mock.lastCall?.[1]?.headers as Record<string, string>).Authorization).toBe(`Token ${USER_KEY}`);
        respond(429);
        await expect(testApiKey('tiingo')).resolves.toEqual({ ok: true, result: 'quota', status: 429 });
    });

    it('sends the Alpha Vantage key as the query parameter it requires, to one GLOBAL_QUOTE request', async () => {
        await saveApiKey({ provider: 'alphavantage', apiKey: USER_KEY, currentPassword: PASSWORD });
        await testApiKey('alphavantage');
        const [url, init] = fetchSpy.mock.lastCall!;
        expect(String(url)).toBe(`https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=IBM&apikey=${USER_KEY}`);
        expect(init).toMatchObject({ cache: 'no-store' });
    });

    it('has nothing to test without a key', async () => {
        await expect(testApiKey('alphavantage')).resolves.toEqual({ ok: false, error: 'no-key' });
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});

describe('logging', () => {
    it('never prints the key while saving, testing or removing', async () => {
        const output: unknown[][] = [];
        for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
            vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { output.push(args); });
        }
        await saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: 'nope' });
        respond(401);
        await saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD });
        respond(503);
        await saveApiKey({ provider: 'tiingo', apiKey: USER_KEY, currentPassword: PASSWORD });
        await testApiKey('tiingo');
        process.env.SECRETS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
        await testApiKey('tiingo');
        await getApiKeyStatus();
        await deleteApiKey({ provider: 'tiingo', currentPassword: PASSWORD });

        expect(output.length).toBeGreaterThan(0);
        const printed = output.map((args) => args.map(String).join(' ')).join('\n');
        expect(printed).not.toContain(USER_KEY);
        expect(printed).not.toContain(USER_KEY.slice(0, 8));
        expect(printed).not.toContain(USER_KEY.slice(-4));
        expect(printed).toContain('[api-keys] saved provider=tiingo user=user-a');
    });
});
