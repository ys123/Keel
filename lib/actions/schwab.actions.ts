'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { auth, requireUserId } from '@/lib/better-auth/auth';
import { isRateLimited } from '@/lib/rate-limit';
import { recordAudit } from '@/lib/audit';
import { hasMasterKey } from '@/lib/secrets/crypto';
import { removeSchwabCredentials, storeSchwabCredentials, validPair } from '@/lib/secrets/schwab';

type Credentials = { appKey: string; appSecret: string };
type Failure = 'unauthorized' | 'insecure' | 'rate-limited' | 'wrong-password' | 'no-master-key' | 'invalid' | 'failed';
type Result = { ok: true } | { ok: false; error: Failure };

async function change(password: unknown, pair?: Credentials): Promise<Result> {
    let userId: string;
    try { userId = await requireUserId(); } catch { return { ok: false, error: 'unauthorized' }; }
    const op = pair ? 'save' : 'delete';
    const refuse = async (error: Failure): Promise<Result> => {
        await recordAudit(userId, 'schwabApp', op, error);
        return { ok: false, error };
    };
    try {
        const requestHeaders = await headers();
        const origin = requestHeaders.get('origin') ?? '';
        if (!/^https:\/\//.test(origin) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) {
            return { ok: false, error: 'insecure' };
        }
        if (await isRateLimited(`schwab-app:${userId}`, 5, 60)) return { ok: false, error: 'rate-limited' };
        if (pair && !hasMasterKey()) return refuse('no-master-key');
        if (pair && !validPair(pair)) return refuse('invalid');
        if (typeof password !== 'string' || !password) return refuse('wrong-password');
        const verified = await auth.api.verifyPassword({ headers: requestHeaders, body: { password } }).catch(() => null);
        if (!verified?.status) return refuse('wrong-password');
        if (pair) {
            const saved = await storeSchwabCredentials(userId, pair);
            await recordAudit(userId, 'schwabApp', saved, 'ok');
        } else {
            await removeSchwabCredentials(userId);
            await recordAudit(userId, 'schwabApp', 'delete', 'ok');
        }
    } catch {
        return refuse('failed');
    }
    revalidatePath('/profile');
    return { ok: true };
}

export async function saveSchwabCredentials(input: Credentials & { currentPassword: string }): Promise<Result> {
    return change(input?.currentPassword, {
        appKey: typeof input?.appKey === 'string' ? input.appKey.trim() : '',
        appSecret: typeof input?.appSecret === 'string' ? input.appSecret.trim() : '',
    });
}

export async function deleteSchwabCredentials(currentPassword: string): Promise<Result> {
    return change(currentPassword);
}
