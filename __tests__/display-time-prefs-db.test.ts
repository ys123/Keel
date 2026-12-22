import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { startMemoryDb, clearMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { userPrefModel } from '@/database/models/user-pref.model';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { getDisplayTimeZoneSetting, setDisplayTimeZone } from '@/lib/actions/display-time.actions';
import { getDisplayTimeZone } from '@/lib/display-time.server';

const auth = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserIdForRead: auth.read, requireUserId: auth.write }));
vi.mock('next/cache', () => ({ revalidatePath: auth.revalidate }));
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());

describe('display time zone persistence', () => {
    beforeAll(startMemoryDb, 120_000);
    afterAll(stopMemoryDb);
    beforeEach(async () => {
        vi.resetAllMocks();
        vi.stubEnv('DISPLAY_TIMEZONE', 'Europe/London');
        auth.read.mockResolvedValue('a');
        auth.write.mockResolvedValue('a');
        await clearMemoryDb();
        await userPrefModel(mongoose).create({ userId: 'a', overviewRange: '3y', focusMode: true, withholdingRate: .15 });
    });
    afterEach(() => { vi.unstubAllEnvs(); });

    it('preserves the overview preference, logs each save and restores the instance default', async () => {
        expect(await getDisplayTimeZoneSetting()).toEqual({ saved: '', fallback: 'Europe/London' });
        expect(await setDisplayTimeZone('Asia/Shanghai')).toEqual({ ok: true });
        expect(await getDisplayTimeZone()).toBe('Asia/Shanghai');
        expect(auth.revalidate).toHaveBeenCalledWith('/', 'layout');
        expect(await setDisplayTimeZone('')).toEqual({ ok: true });
        expect(await getDisplayTimeZone()).toBe('Europe/London');
        const pref = await userPrefModel(mongoose).findOne({ userId: 'a' }).lean();
        expect(pref).toMatchObject({ overviewRange: '3y', focusMode: true, withholdingRate: .15 });
        expect(pref?.displayTimeZone).toBeUndefined();
        const events = await behaviorEventModel(mongoose).find({ userId: 'a', type: 'rule_change' }).sort({ _id: 1 }).lean();
        expect(events.map(e => e.data)).toEqual([{ setting: 'displayTimeZone', value: 'Asia/Shanghai' },
            { setting: 'displayTimeZone', value: null }]);
    });

    it('reads and writes only the authenticated user and falls back for invalid stored data', async () => {
        await setDisplayTimeZone('Asia/Tokyo');
        auth.read.mockResolvedValue('b');
        auth.write.mockResolvedValue('b');
        expect(await getDisplayTimeZone()).toBe('Europe/London');
        await setDisplayTimeZone('America/New_York');
        expect(await getDisplayTimeZone()).toBe('America/New_York');
        await userPrefModel(mongoose).updateOne({ userId: 'b' }, { $set: { displayTimeZone: 'Bad/Zone' } });
        expect(await getDisplayTimeZone()).toBe('Europe/London');
        auth.read.mockResolvedValue('a');
        expect(await getDisplayTimeZone()).toBe('Asia/Tokyo');
    });

    it('refuses invalid values without deleting a saved zone or producing audit events', async () => {
        await setDisplayTimeZone('UTC');
        for (const value of [null, [], 123, { zone: 'UTC' }, ' ', 'Nonsense', '+08:00', 'x'.repeat(65)]) {
            expect(await setDisplayTimeZone(value as string)).toEqual({ ok: false, error: 'invalid' });
        }
        expect(await getDisplayTimeZone()).toBe('UTC');
        expect(await behaviorEventModel(mongoose).countDocuments()).toBe(1);
        expect(auth.revalidate).toHaveBeenCalledTimes(1);
    });

    it('allows the signed-out fallback and rejects a revoked session on write', async () => {
        auth.read.mockRejectedValue(new Error('Unauthorized'));
        expect(await getDisplayTimeZone()).toBe('Europe/London');
        auth.write.mockRejectedValue(new Error('Unauthorized'));
        await expect(setDisplayTimeZone('Asia/Shanghai')).rejects.toThrow('Unauthorized');
        expect(await behaviorEventModel(mongoose).countDocuments()).toBe(0);
        expect(auth.revalidate).not.toHaveBeenCalled();
    });
});
