'use server';

// Profile → Broker connection → IBKR, and the IBKR panel of /ledger (R10). Callable from the browser, so nothing here
// returns the token or its ciphertext: only its last four characters, the Query ID, the expiry and sync outcomes.
// The user always comes from the session.

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { ibkrConnectionModel } from '@/database/models/ibkr-connection.model';
import { auth, requireUserId, requireUserIdForRead } from '@/lib/better-auth/auth';
import { isRateLimited } from '@/lib/rate-limit';
import { encryptSecret, hasMasterKey, KEY_VERSION, secretAad } from '@/lib/secrets/crypto';
import { sendFlexRequest, type FlexError } from '@/lib/ibkr/flex';
import { IBKR_SECRET_PURPOSE, ibkrPortfolioId, readIbkrCredentials, runIbkrSync, type IbkrSyncResult } from '@/lib/ibkr/sync';
import { QUERY_ID_RE, TOKEN_RE, tokenState, type TokenState } from '@/lib/ibkr/token';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { recentAudit, recordAudit, type AuditRow } from '@/lib/audit';

export type IbkrStatus = {
    connected: boolean;
    unreadable: boolean;
    last4?: string;
    queryId?: string;
    expiresOn?: string;
    token?: TokenState;
    lastSyncAt?: string;
    /** The crontab's last pull (R64 label) */
    lastCronAt?: string;
    lastSyncOk?: boolean;
    lastError?: string;
    lastAdded?: number;
    paused: { action: string; count: number; example: string }[];
    /** Records the last successful pull could not book (non-USD, no amount, …) */
    lastWarningCount?: number;
    lastWarnings?: string[];
    canSave: boolean;
    cannotSaveReason?: 'no-master-key' | 'no-password';
};

export type IbkrActionError = 'unauthorized' | 'rate-limited' | 'wrong-password' | 'no-master-key' | 'bad-token'
    | 'bad-query' | 'bad-date' | 'not-connected' | 'tooLarge' | 'failed';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_XML_BYTES = 8_000_000;
const revalidate = () => { for (const p of ['/profile', '/ledger', '/dashboard']) revalidatePath(p); };

async function hasPasswordSignIn(): Promise<boolean> {
    try {
        const accounts = await auth.api.listUserAccounts({ headers: await headers() });
        return accounts.some((a: { providerId: string }) => a.providerId === 'credential');
    } catch {
        return false;
    }
}

async function passwordMatches(password: unknown): Promise<boolean> {
    if (typeof password !== 'string' || !password) return false;
    try {
        await auth.api.verifyPassword({ headers: await headers(), body: { password } });
        return true;
    } catch {
        return false;
    }
}

export async function getIbkrStatus(): Promise<IbkrStatus> {
    const userId = await requireUserIdForRead();
    let cannotSaveReason: IbkrStatus['cannotSaveReason'];
    if (!hasMasterKey()) cannotSaveReason = 'no-master-key';
    else if (!await hasPasswordSignIn()) cannotSaveReason = 'no-password';
    const base = { canSave: !cannotSaveReason, cannotSaveReason, paused: [] as IbkrStatus['paused'], lastWarnings: [] as string[] };
    try {
        const db = await connectToDatabase();
        const row = await ibkrConnectionModel(db).findOne({ userId }).lean();
        if (!row) return { ...base, connected: false, unreadable: false };
        const creds = await readIbkrCredentials(userId);
        return {
            ...base,
            connected: true,
            unreadable: creds.state === 'unreadable',
            last4: row.last4,
            queryId: row.queryId,
            expiresOn: row.expiresOn,
            token: tokenState(row.expiresOn, nowInNewYork().date),
            lastSyncAt: row.lastSyncAt ? new Date(row.lastSyncAt).toISOString() : undefined,
            lastCronAt: row.lastCronAt ? new Date(row.lastCronAt).toISOString() : undefined,
            lastSyncOk: row.lastSyncOk,
            lastError: row.lastError || undefined,
            lastAdded: row.lastAdded,
            paused: (row.paused ?? []).map((p) => ({ action: p.action, count: p.count, example: p.example })),
            lastWarningCount: row.lastWarningCount,
            lastWarnings: (row.lastWarnings ?? []).slice(0, 20),
        };
    } catch {
        return { ...base, connected: false, unreadable: false };
    }
}

/** Saves the token (encrypted), Query ID and expiry. A blank token keeps the saved one (to change only the ID or date). */
export async function saveIbkrConnection(input: { token: string; queryId: string; expiresOn: string; currentPassword: string }): Promise<{ ok: true } | { ok: false; error: IbkrActionError }> {
    let userId: string;
    try { userId = await requireUserId(); } catch { return { ok: false, error: 'unauthorized' }; }
    if (await isRateLimited(`ibkr:${userId}`, 5, 60)) return { ok: false, error: 'rate-limited' };
    if (!hasMasterKey()) return { ok: false, error: 'no-master-key' };
    const token = String(input?.token ?? '').trim();
    const queryId = String(input?.queryId ?? '').trim();
    const expiresOn = String(input?.expiresOn ?? '').trim();
    if (!QUERY_ID_RE.test(queryId)) return { ok: false, error: 'bad-query' };
    if (!DATE.test(expiresOn) || Number.isNaN(Date.parse(expiresOn))) return { ok: false, error: 'bad-date' };
    if (token && !TOKEN_RE.test(token)) return { ok: false, error: 'bad-token' };
    if (!await passwordMatches(input?.currentPassword)) {
        console.log(`[ibkr] save refused user=${userId} reason=wrong-password`);
        await recordAudit(userId, 'ibkr', token ? 'save' : 'update', 'wrong-password');
        return { ok: false, error: 'wrong-password' };
    }
    let op: 'save' | 'replace' | 'update' = token ? 'save' : 'update';
    try {
        const db = await connectToDatabase();
        const Conn = ibkrConnectionModel(db);
        if (!token) {
            const res = await Conn.updateOne({ userId }, { $set: { queryId, expiresOn } });
            if (!res.matchedCount) return { ok: false, error: 'bad-token' };
        } else {
            const portfolioId = await ibkrPortfolioId(userId);
            const encrypted = encryptSecret(token, secretAad(userId, IBKR_SECRET_PURPOSE));
            const res = await Conn.updateOne(
                { userId },
                { $set: { ...encrypted, keyVersion: KEY_VERSION, last4: token.slice(-4), queryId, expiresOn }, $setOnInsert: { paused: [], ...(portfolioId && { portfolioId }) } },
                { upsert: true },
            );
            if (!res.upsertedCount) op = 'replace';
        }
    } catch {
        console.error(`[ibkr] save failed user=${userId}`);
        await recordAudit(userId, 'ibkr', op, 'failed');
        return { ok: false, error: 'failed' };
    }
    await recordAudit(userId, 'ibkr', op, 'ok', token ? token.slice(-4) : undefined);
    console.log(`[ibkr] saved user=${userId}`);
    revalidate();
    return { ok: true };
}

export async function deleteIbkrConnection(input: { currentPassword: string }): Promise<{ ok: true } | { ok: false; error: IbkrActionError }> {
    let userId: string;
    try { userId = await requireUserId(); } catch { return { ok: false, error: 'unauthorized' }; }
    if (await isRateLimited(`ibkr:${userId}`, 5, 60)) return { ok: false, error: 'rate-limited' };
    if (!await passwordMatches(input?.currentPassword)) {
        await recordAudit(userId, 'ibkr', 'delete', 'wrong-password');
        return { ok: false, error: 'wrong-password' };
    }
    const removed = await ibkrConnectionModel(await connectToDatabase()).findOneAndDelete({ userId }, { projection: { last4: 1 } }).lean();
    await recordAudit(userId, 'ibkr', 'delete', removed ? 'ok' : 'not-connected', removed?.last4);
    console.log(`[ibkr] removed user=${userId}`);
    revalidate();
    return { ok: true };
}

/** SendRequest only: is the token valid and the Query ID right? Uses one of IBKR's 10 requests a minute. */
export async function testIbkrConnection(): Promise<{ ok: true } | { ok: false; error: IbkrActionError | FlexError; code?: string }> {
    let userId: string;
    try { userId = await requireUserId(); } catch { return { ok: false, error: 'unauthorized' }; }
    if (await isRateLimited(`ibkr:${userId}`, 5, 60)) return { ok: false, error: 'rate-limited' };
    const creds = await readIbkrCredentials(userId);
    if (creds.state !== 'ok') {
        await recordAudit(userId, 'ibkr', 'test', 'not-connected');
        return { ok: false, error: 'not-connected' };
    }
    const res = await sendFlexRequest(creds.token, creds.queryId);
    await recordAudit(userId, 'ibkr', 'test', res.ok ? 'ok' : String(res.error).toLowerCase(), creds.token.slice(-4));
    return res.ok ? { ok: true } : { ok: false, error: res.error, code: res.code };
}

/** "Pull now" on /ledger and Profile: the same pull as the daily one. */
export async function syncIbkrNow(): Promise<IbkrSyncResult | { ok: false; error: 'unauthorized' | 'rate-limited' }> {
    let userId: string;
    try { userId = await requireUserId(); } catch { return { ok: false, error: 'unauthorized' }; }
    if (await isRateLimited(`ibkr-sync:${userId}`, 2, 60)) return { ok: false, error: 'rate-limited' };
    const res = await runIbkrSync(userId);
    revalidate();
    return res;
}

/** One-time history backfill: a Flex XML exported from Client Portal, through the same parser and de-duplication. */
export async function uploadIbkrXml(fileName: string, text: string): Promise<IbkrSyncResult | { ok: false; error: 'unauthorized' | 'tooLarge' | 'rate-limited' }> {
    let userId: string;
    try { userId = await requireUserId(); } catch { return { ok: false, error: 'unauthorized' }; }
    if (typeof text !== 'string' || text.length > MAX_XML_BYTES) return { ok: false, error: 'tooLarge' };
    // Parsing up to 8 MB runs on the server's one thread (a small host with little RAM): a few files a minute is plenty,
    // including the re-run after classifying an unknown Cash Transactions type
    if (await isRateLimited(`ibkr-upload:${userId}`, 6, 60)) return { ok: false, error: 'rate-limited' };
    const res = await runIbkrSync(userId, { fileName: String(fileName ?? '').slice(0, 200), xml: text });
    revalidate();
    return res;
}

/** The last five secret operations (R35), for Profile → Broker connection. Never holds a token or key. */
export async function getSecretAudit(): Promise<AuditRow[]> {
    const userId = await requireUserIdForRead();
    return recentAudit(userId, 5);
}
