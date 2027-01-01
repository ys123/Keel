import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { startMemoryDb, stopMemoryDb, clearMemoryDb } from './helpers/memory-db';
import { deleteSchwabCredentials, saveSchwabCredentials } from '@/lib/actions/schwab.actions';
import { getSchwabStatus } from '@/lib/secrets/schwab';
import { decryptSecret, secretAad, type EncryptedSecret } from '@/lib/secrets/crypto';

let user = 'user-a';
let origin = 'https://keel.example';
const verify = vi.fn();
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/headers', () => ({ headers: async () => new Headers({ origin }) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/better-auth/auth', () => ({
    requireUserId: async () => { if (!user) throw Error(); return user; },
    auth: { api: { verifyPassword: () => verify() } },
}));

const pair = { appKey: 'demo-key-9137', appSecret: 'demo-secret-5824' };
const password = 'test-password';
const save = (values = pair) => saveSchwabCredentials({ ...values, currentPassword: password });
const rows = () => mongoose.connection.db!.collection<EncryptedSecret & { _id: string }>('schwab_connections');
const audits = () => mongoose.connection.db!.collection('audit_events');

beforeAll(startMemoryDb, 120_000);
afterAll(async () => { vi.unstubAllEnvs(); await stopMemoryDb(); });
beforeEach(async () => {
    await clearMemoryDb();
    user = 'user-a';
    origin = 'https://keel.example';
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    verify.mockReset().mockResolvedValue({ status: true });
});

it('encrypts both fields together, returns only status and time, and audits without fragments', async () => {
    expect(await getSchwabStatus(user)).toEqual({ state: 'empty' });
    expect(await save()).toEqual({ ok: true });
    const row = (await rows().findOne({ _id: user }))!;
    const status = await getSchwabStatus(user);
    expect(status).toEqual({ state: 'saved', updatedAt: expect.any(String) });
    const operations = await audits().find().toArray();
    expect(operations).toMatchObject([{ target: 'schwabApp', op: 'save', result: 'ok' }]);
    expect(operations[0]).not.toHaveProperty('last4');
    const stored = JSON.stringify([row, operations, status]);
    for (const text of [pair.appKey, pair.appSecret, password]) expect(stored).not.toContain(text);
    expect(JSON.parse(decryptSecret(row, secretAad(user, 'schwab-app-v1')))).toEqual(pair);
    expect(await save()).toEqual({ ok: true });
    expect((await rows().findOne({ _id: user }))!.iv).not.toBe(row.iv);
});

it('isolates users, replaces the whole pair, and deletes only the current user’s credentials', async () => {
    await save();
    user = 'user-b';
    expect(await getSchwabStatus(user)).toEqual({ state: 'empty' });
    await save();
    const changed = { appKey: 'new-key', appSecret: 'new-secret' };
    expect(await save(changed)).toEqual({ ok: true });
    expect(await rows().countDocuments()).toBe(2);
    const row = (await rows().findOne({ _id: user }))!;
    expect(JSON.parse(decryptSecret(row, secretAad(user, 'schwab-app-v1')))).toEqual(changed);
    expect(await audits().countDocuments({ op: 'replace' })).toBe(1);
    expect(await deleteSchwabCredentials(password)).toEqual({ ok: true });
    expect(await getSchwabStatus(user)).toEqual({ state: 'empty' });
    expect((await getSchwabStatus('user-a')).state).toBe('saved');
});

it('rejects moved or corrupted secrets and missing or changed encryption keys', async () => {
    await save();
    const row = (await rows().findOne({ _id: user }))!;
    await rows().insertOne({ ...row, _id: 'user-b' });
    expect(await getSchwabStatus('user-b')).toEqual({ state: 'unreadable' });
    await rows().updateOne({ _id: user }, { $set: { authTag: '' } });
    expect(await getSchwabStatus(user)).toEqual({ state: 'unreadable' });
    await rows().updateOne({ _id: user }, { $set: { authTag: row.authTag } });
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    expect(await getSchwabStatus(user)).toEqual({ state: 'unreadable' });
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', '');
    expect(await save()).toEqual({ ok: false, error: 'no-master-key' });
    expect((await rows().findOne({ _id: user }))!.ciphertext).toBe(row.ciphertext);
    expect(await deleteSchwabCredentials(password)).toEqual({ ok: true });
});

it('refuses an incomplete replacement and requires a verified password for both operations', async () => {
    await save();
    const row = await rows().findOne({});
    expect(await save({ ...pair, appSecret: '   ' })).toEqual({ ok: false, error: 'invalid' });
    expect(await save({ ...pair, appKey: 'a b' })).toEqual({ ok: false, error: 'invalid' });
    verify.mockResolvedValueOnce({ status: false }).mockRejectedValueOnce(Error('denied'));
    expect(await save()).toEqual({ ok: false, error: 'wrong-password' });
    expect(await deleteSchwabCredentials(password)).toEqual({ ok: false, error: 'wrong-password' });
    expect(await rows().findOne({})).toEqual(row);
    expect(await save()).toEqual({ ok: false, error: 'rate-limited' });
});

it('requires a session and rejects remote HTTP while allowing loopback development', async () => {
    user = '';
    expect(await save()).toEqual({ ok: false, error: 'unauthorized' });
    expect(await deleteSchwabCredentials(password)).toEqual({ ok: false, error: 'unauthorized' });
    user = 'user-a';
    for (origin of ['http://192.168.1.11', 'http://localhost.example', '']) {
        expect(await save()).toEqual({ ok: false, error: 'insecure' });
    }
    expect(verify).not.toHaveBeenCalled();
    origin = 'http://127.0.0.1:3000';
    expect(await save()).toEqual({ ok: true });
});

it('rejects invalid key material or a malformed pair without storing it or echoing input', async () => {
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'not-a-valid-master-key');
    expect(await save()).toEqual({ ok: false, error: 'no-master-key' });
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    expect(await save({ ...pair, appKey: 'x'.repeat(513) })).toEqual({ ok: false, error: 'invalid' });
    expect(await save({ ...pair, appSecret: 'first\nsecond' })).toEqual({ ok: false, error: 'invalid' });
    expect(await deleteSchwabCredentials('')).toEqual({ ok: false, error: 'wrong-password' });
    expect(verify).not.toHaveBeenCalled();
    expect(await rows().countDocuments()).toBe(0);
});

it('keeps exactly one complete pair during concurrent replacement and shares the limit with deletion', async () => {
    await save();
    const pairs = Array.from({ length: 4 }, (_, i) => ({ appKey: 'demo-key-' + i, appSecret: 'demo-secret-' + i }));
    expect((await Promise.all(pairs.map(save))).every(result => result.ok)).toBe(true);
    expect(await deleteSchwabCredentials(password)).toEqual({ ok: false, error: 'rate-limited' });
    expect(await rows().countDocuments()).toBe(1);
    const row = (await rows().findOne({ _id: user }))!;
    expect(pairs).toContainEqual(JSON.parse(decryptSecret(row, secretAad(user, 'schwab-app-v1'))));
    user = 'user-b';
    expect(await save()).toEqual({ ok: true });
});

it('preserves the previous pair if storage rejects an update and reports only a generic failure', async () => {
    await save();
    const before = await rows().findOne({});
    const write = vi.spyOn(mongoose.mongo.Collection.prototype, 'updateOne').mockRejectedValueOnce(Error(pair.appSecret));
    try {
        expect(await save()).toEqual({ ok: false, error: 'failed' });
    } finally {
        write.mockRestore();
    }
    expect(await rows().findOne({})).toEqual(before);
    expect(JSON.stringify(await audits().find().toArray())).not.toContain(pair.appSecret);
});
