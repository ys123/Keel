import 'server-only';
// Deliberately NOT a 'use server' module: every export of one is callable from the browser, and getApiKey returns a
// decrypted key. Only server code (the card actions, api-keys.actions.ts) imports this.

import { cache } from 'react';
import { connectToDatabase } from '@/database/mongoose';
import { userSecretModel, type UserSecretProvider } from '@/database/models/user-secret.model';
import { getSession } from '@/lib/better-auth/auth';
import { decryptSecret, secretAad } from '@/lib/secrets/crypto';
import { TIINGO_URL, tiingoError } from '@/lib/tiingo';
import { DEFAULT_TIINGO_PLAN, parseTiingoPlan, type TiingoPlan } from '@/lib/tiingo-plan';
import { ALPHA_VANTAGE_URL, alphaVantageError, type ProviderError } from '@/lib/actions/fundamentals.helpers';

export type ApiKeyProvider = UserSecretProvider;

const ENV_NAMES: Record<ApiKeyProvider, readonly string[]> = {
    alphavantage: ['ALPHA_VANTAGE_API_KEY'],
    tiingo: ['TIINGO_API_KEY'],
    // A pool (comma-separated) in FINNHUB_API_KEYS; envApiKey gives the first one (tests and "is there one")
    finnhub: ['FINNHUB_API_KEYS', 'NEXT_PUBLIC_FINNHUB_API_KEY', 'FINNHUB_API_KEY'],
};

// The server-wide fallback key from .env, used when a user has saved none.
export const envApiKey = (provider: ApiKeyProvider): string => {
    for (const name of ENV_NAMES[provider]) {
        const first = process.env[name]?.split(',').map((k) => k.trim()).find(Boolean);
        if (first) return first;
    }
    return '';
};

export type StoredKey =
    | { state: 'none' }
    | { state: 'ok'; key: string; last4?: string; updatedAt?: Date; plan: TiingoPlan }
    | { state: 'unreadable'; last4?: string; updatedAt?: Date; plan: TiingoPlan };

/** TIINGO_PLAN from .env: the plan of the server's TIINGO_API_KEY (a saved key carries its own, from Profile). */
export const envTiingoPlan = (): TiingoPlan => parseTiingoPlan(process.env.TIINGO_PLAN);

// The user's saved key for a provider, decrypted. A row that no longer decrypts (the master key changed or is
// missing) counts as unreadable, never as an error the page has to handle.
export async function readStoredKey(userId: string, provider: ApiKeyProvider): Promise<StoredKey> {
    const db = await connectToDatabase();
    const row = await userSecretModel(db).findOne({ userId, provider }).lean();
    if (!row) return { state: 'none' };
    try {
        const key = decryptSecret({ ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag }, secretAad(userId, provider));
        return { state: 'ok', key, last4: row.last4, updatedAt: row.updatedAt, plan: parseTiingoPlan(row.plan) };
    } catch {
        console.warn(`[api-keys] stored key unreadable provider=${provider} user=${userId}; using the server key`);
        return { state: 'unreadable', last4: row.last4, updatedAt: row.updatedAt, plan: parseTiingoPlan(row.plan) };
    }
}

async function currentUserId(): Promise<string | null> {
    try {
        return (await getSession())?.user?.id ?? null;
    } catch {
        return null; // no request scope (build, scripts) or no database: no user key
    }
}

// The key a card should use for the signed-in user: their own saved key, else the .env key, else ''.
// cache(): one database read and one decryption per request, however many calls.
export const getApiKey = cache(async (provider: ApiKeyProvider): Promise<string> => {
    const userId = await currentUserId();
    if (userId) {
        try {
            const stored = await readStoredKey(userId, provider);
            if (stored.state === 'ok') return stored.key;
        } catch {
            console.warn(`[api-keys] could not read the saved key provider=${provider}; using the server key`);
        }
    }
    return envApiKey(provider);
});

export type TiingoCredentials = { key: string; plan: TiingoPlan };

/** The Tiingo key `userId` uses (their saved key, else the .env key, else '') and the plan that key is on. */
export async function tiingoCredentialsFor(userId: string | null): Promise<TiingoCredentials> {
    if (userId) {
        try {
            const stored = await readStoredKey(userId, 'tiingo');
            if (stored.state === 'ok') return { key: stored.key, plan: stored.plan };
        } catch {
            console.warn('[api-keys] could not read the saved key provider=tiingo; using the server key');
        }
    }
    const key = envApiKey('tiingo');
    return { key, plan: key ? envTiingoPlan() : DEFAULT_TIINGO_PLAN };
}

/** The signed-in user's Tiingo key and its plan; same choice as getApiKey('tiingo'). One read per request. */
export const getTiingoCredentials = cache(async (): Promise<TiingoCredentials> => tiingoCredentialsFor(await currentUserId()));

/**
 * R25: the instance owner, the only account whose saved key a background job may use. The account with the
 * `OWNER_EMAIL` address from .env; without that setting, the account that signed up first. '' when there is none
 * (or OWNER_EMAIL names no account: then nobody's key is used, rather than guessing).
 */
export async function ownerUserId(): Promise<string> {
    const db = (await connectToDatabase()).connection.db;
    if (!db) return '';
    const email = process.env.OWNER_EMAIL?.trim().toLowerCase();
    const users = db.collection<{ _id: unknown; id?: string; email?: string; createdAt?: Date }>('user');
    const row = email
        ? await users.findOne({ email }, { projection: { _id: 1, id: 1 } })
        : (await users.find({}, { projection: { _id: 1, id: 1 } }).sort({ createdAt: 1, _id: 1 }).limit(1).toArray())[0];
    if (!row) return '';
    return String(row.id ?? row._id);
}

/**
 * The Tiingo key for the scheduled daily-bar fill (R18), which runs with no signed-in user: the .env key first; without
 * one, the instance owner's saved Tiingo key (R25). Another account's key is never used for a background job, however
 * recently it was saved. Only the cron-authorized fill asks for it, never a request a visitor can make. Daily bars are
 * market data shared by every user, so the key only pays for the request. Never used for anything but Tiingo.
 */
export async function getBackgroundTiingoKey(): Promise<string> {
    return (await getBackgroundTiingoCredentials()).key;
}

/** getBackgroundTiingoKey's key and the plan it is on (TIINGO_PLAN for the .env key, the owner's choice for theirs). */
export async function getBackgroundTiingoCredentials(): Promise<TiingoCredentials> {
    const key = envApiKey('tiingo');
    if (key) return { key, plan: envTiingoPlan() };
    try {
        const owner = await ownerUserId();
        if (owner) {
            const stored = await readStoredKey(owner, 'tiingo');
            if (stored.state === 'ok') return { key: stored.key, plan: stored.plan };
        }
    } catch {
        console.warn('[api-keys] could not read the owner\'s Tiingo key for a background call');
    }
    return { key: '', plan: DEFAULT_TIINGO_PLAN };
}

export type ProbeResult =
    | { result: 'ok'; status: number }
    | { result: 'invalid'; status: number }
    | { result: 'quota'; status: number }
    | { result: 'unreachable'; status?: number };

const PROBE_TIMEOUT_MS = 5000;

// Alpha Vantage answers most errors with HTTP 200 and an error body, so the body decides.
function probeFromBody(error: ProviderError | null, status: number): ProbeResult {
    if (!error || error === 'no-data' || error === 'plan') return { result: 'ok', status }; // the key itself was accepted
    if (error === 'invalid') return { result: 'invalid', status };
    if (error === 'quota' || error === 'burst') return { result: 'quota', status };
    return { result: 'unreachable', status };
}

// One cheap request with the given key (Tiingo counts it against its 50 an hour). The key goes in a header, except
// for Alpha Vantage, which only takes it as a query parameter: that URL is built here and in
// fundamentals.actions.ts only, and never logged.
export async function probeApiKey(provider: ApiKeyProvider, apiKey: string): Promise<ProbeResult> {
    let url: URL;
    let headers: Record<string, string> = {};
    if (provider === 'finnhub') {
        // R61: one quote; 401/403 = invalid, 429 = quota
        url = new URL('https://finnhub.io/api/v1/quote');
        url.searchParams.set('symbol', 'AAPL');
        headers = { 'X-Finnhub-Token': apiKey };
    } else if (provider === 'tiingo') {
        // Ticker metadata: one request against the hourly 50, and it checks the token (the /api/test ping doesn't)
        url = new URL(`${TIINGO_URL}/tiingo/daily/spy`);
        headers = { Authorization: `Token ${apiKey}` };
    } else {
        url = new URL(ALPHA_VANTAGE_URL);
        url.searchParams.set('function', 'GLOBAL_QUOTE');
        url.searchParams.set('symbol', 'IBM');
        url.searchParams.set('apikey', apiKey);
    }
    try {
        const response = await fetch(url.toString(), {
            headers,
            cache: 'no-store',
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        const { status } = response;
        if (provider === 'tiingo') {
            const error = tiingoError(status, await response.json().catch(() => null));
            if (error === 'invalid') return { result: 'invalid', status };
            if (error === 'quota') return { result: 'quota', status };
            return error === null || error === 'no-data' ? { result: 'ok', status } : { result: 'unreachable', status };
        }
        if (status === 401 || status === 403) return { result: 'invalid', status };
        if (status === 429) return { result: 'quota', status };
        if (provider === 'finnhub') return response.ok ? { result: 'ok', status } : { result: 'unreachable', status };
        if (response.ok) return probeFromBody(alphaVantageError(await response.json().catch(() => null)), status);
        return { result: 'unreachable', status };
    } catch {
        return { result: 'unreachable' };
    }
}
