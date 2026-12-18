import 'server-only';
// R61: which Finnhub key(s) a request uses. Same order as Tiingo: the signed-in user's key saved in Profile → the server's
// .env pool (FINNHUB_API_KEYS, comma-separated, or FINNHUB_API_KEY / NEXT_PUBLIC_FINNHUB_API_KEY) → none. A call with no
// signed-in user (the scheduled jobs, a shared-cache refresh after the response) uses the instance owner's saved key, else
// the .env pool. Responses stay cached by URL for everyone (market data doesn't depend on the key).
// Kept a minute in memory per user, so a page of 50 quotes doesn't decrypt 50 times; saving or deleting the key clears it.

import { getSession } from '@/lib/better-auth/auth';
import { ownerUserId, readStoredKey } from '@/lib/secrets/api-keys';

const env = process.env; // read through an alias: `next build` would freeze a literal process.env.NEXT_PUBLIC_*
export const FINNHUB_ENV_NAMES = ['FINNHUB_API_KEYS', 'FINNHUB_API_KEY', 'NEXT_PUBLIC_FINNHUB_API_KEY'] as const;

export function envFinnhubKeys(): string[] {
    return (env.FINNHUB_API_KEYS || env.NEXT_PUBLIC_FINNHUB_API_KEY || env.FINNHUB_API_KEY || '')
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);
}

const TTL_MS = 60_000;
const memo = new Map<string, { keys: string[]; until: number }>();

export function forgetFinnhubKeys() {
    memo.clear();
}

async function currentUserId(): Promise<string | null> {
    try {
        return (await getSession())?.user?.id ?? null;
    } catch {
        return null; // no request scope (a background refresh, a script): no session
    }
}

async function savedKey(userId: string): Promise<string | null> {
    try {
        const stored = await readStoredKey(userId, 'finnhub');
        return stored.state === 'ok' ? stored.key : null;
    } catch {
        console.warn('[api-keys] could not read the saved key provider=finnhub; using the server key');
        return null;
    }
}

/** The keys for `userId` (null = no session: the owner's saved key, else .env). */
export async function finnhubKeysFor(userId: string | null): Promise<string[]> {
    const memoKey = userId ?? ':background';
    const hit = memo.get(memoKey);
    if (hit && hit.until > Date.now()) return hit.keys;
    let own: string | null = null;
    if (userId) own = await savedKey(userId);
    else {
        const owner = await ownerUserId().catch(() => '');
        if (owner) own = await savedKey(owner);
    }
    const keys = own ? [own] : envFinnhubKeys();
    // One entry per signed-in user: drop the expired ones now and then, so the map doesn't grow with every account
    if (memo.size >= 200) for (const [k, v] of memo) if (v.until <= Date.now()) memo.delete(k);
    memo.set(memoKey, { keys, until: Date.now() + TTL_MS });
    return keys;
}

export async function getFinnhubKeys(): Promise<string[]> {
    return finnhubKeysFor(await currentUserId());
}
