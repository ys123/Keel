'use server';

// R61: Profile → API keys → "Pull now", one per data source, next to Delete. Touches no secret, so no password; each
// source once a minute per user; each click is an audit row ("Recent operations"). Returns counts only: never a key.

import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { fillModel } from '@/database/models/ledger.model';
import { watchlistModel } from '@/database/models/watchlist.model';
import { requireUserId } from '@/lib/better-auth/auth';
import { isRateLimited } from '@/lib/rate-limit';
import { recordAudit } from '@/lib/audit';
import { syncStoredBars } from '@/lib/market/daily-bars';
import { readPolicySymbols } from '@/lib/policy-store';
import { getApiKey, getBackgroundTiingoCredentials, ownerUserId } from '@/lib/secrets/api-keys';
import { getFinnhubKeys } from '@/lib/secrets/finnhub-keys';
import { refetchQuotes } from '@/lib/market/finnhub-client';
import { hasFinnhubQuotes } from '@/lib/markets';
import { isUsEtp } from '@/lib/actions/finnhub.actions';
import { ALPHA_VANTAGE_DAILY_CAP, alphaVantageUsedToday, refetchEtfProfile } from '@/lib/actions/fundamentals.actions';
import type { BarFailureReason } from '@/database/models/market-bar-status.model';

export type PullProvider = 'tiingo' | 'alphavantage' | 'finnhub';
export type PullError = 'unauthorized' | 'bad-provider' | 'rate-limited' | 'no-key' | 'quota' | 'owner-only' | 'failed';

/** At most this many Alpha Vantage requests per click; Finnhub quotes per click (not exported: a "use server" file may export async functions only). */
const AV_PULL_MAX = 5;
const FINNHUB_PULL_MAX = 60;

export type PullResult =
    | { ok: true; provider: 'tiingo'; at: string; updated: number; added: number; failed: number; remaining: number; requests: number; reasons: BarFailureReason[] }
    | { ok: true; provider: 'alphavantage'; at: string; requested: number; refreshed: number; failed: number; usedToday: number; cap: number; left: number }
    | { ok: true; provider: 'finnhub'; at: string; refreshed: number; symbols: number }
    | { ok: false; error: PullError };

export type PullStatus = { alphaVantageUsedToday: number; alphaVantageCap: number };

const PROVIDERS: readonly PullProvider[] = ['tiingo', 'alphavantage', 'finnhub'];

async function currentUser(): Promise<string | null> {
    try {
        return await requireUserId();
    } catch {
        return null;
    }
}

async function heldSymbols(userId: string): Promise<string[]> {
    const db = await connectToDatabase();
    const held = (await fillModel(db).distinct('symbol', { userId })) as string[];
    return held.map((s) => String(s).toUpperCase());
}

async function watchedSymbols(userId: string): Promise<string[]> {
    const db = await connectToDatabase();
    const watched = (await watchlistModel(db).distinct('symbol', { userId })) as string[];
    return watched.map((s) => String(s).toUpperCase());
}

export async function getPullStatus(): Promise<PullStatus> {
    if (!(await currentUser())) return { alphaVantageUsedToday: 0, alphaVantageCap: ALPHA_VANTAGE_DAILY_CAP };
    return { alphaVantageUsedToday: await alphaVantageUsedToday(), alphaVantageCap: ALPHA_VANTAGE_DAILY_CAP };
}

/** The ETFs a pull may refresh: the user's basket and holdings, ETFs only (a stock would still spend a request).
 *  Not exported: every export of a "use server" file is callable from the browser with any argument, and this one takes
 *  a user id (it would list another account's basket and holdings). */
async function etfsToRefresh(userId: string): Promise<string[]> {
    const [basket, held] = await Promise.all([readPolicySymbols(userId), heldSymbols(userId)]);
    const basketSet = new Set(basket.map((s) => s.toUpperCase()));
    const candidates = [...new Set([...basketSet, ...held])].sort();
    const etfs: string[] = [];
    for (const s of candidates) if (basketSet.has(s) || await isUsEtp(s).catch(() => false)) etfs.push(s);
    return etfs;
}

export async function pullNow(provider: PullProvider): Promise<PullResult> {
    const userId = await currentUser();
    if (!userId) return { ok: false, error: 'unauthorized' };
    if (!PROVIDERS.includes(provider)) return { ok: false, error: 'bad-provider' };
    if (await isRateLimited(`pull:${provider}:${userId}`, 1, 60)) return { ok: false, error: 'rate-limited' };
    const at = new Date().toISOString();
    try {
        const result = await run(provider, userId, at);
        await recordAudit(userId, provider, 'pull', result.ok ? 'ok' : result.error);
        if (result.ok) revalidatePath('/profile');
        console.log(`[pull] provider=${provider} user=${userId} ok=${result.ok}`);
        return result;
    } catch (e) {
        console.error(`[pull] provider=${provider} user=${userId} failed:`, e instanceof Error ? e.message : e);
        await recordAudit(userId, provider, 'pull', 'failed');
        return { ok: false, error: 'failed' };
    }
}

async function run(provider: PullProvider, userId: string, at: string): Promise<PullResult> {
    if (provider === 'tiingo') {
        // The same function as the daily scheduled call (/api/market/sync-bars): one run at a time, same request budget.
        // It runs on the background key (.env, else the instance owner's saved key) and refreshes every stored symbol,
        // so only the owner may start it: another account's click must not spend the owner's Tiingo plan.
        const owner = await ownerUserId().catch(() => '');
        if (!owner || owner !== userId) return { ok: false, error: 'owner-only' };
        if (!(await getBackgroundTiingoCredentials()).key) return { ok: false, error: 'no-key' };
        const r = await syncStoredBars(new Date(), 'manual');
        if (r.stoppedBy === 'invalidKey' && r.updated + r.added === 0) return { ok: false, error: 'no-key' };
        return {
            ok: true, provider, at, updated: r.updated, added: r.added, failed: r.failed, remaining: r.remaining, requests: r.requests,
            reasons: [...new Set(Object.values(r.failures))],
        };
    }
    if (provider === 'alphavantage') {
        if (!(await getApiKey('alphavantage'))) return { ok: false, error: 'no-key' };
        const used = await alphaVantageUsedToday();
        const left = Math.max(0, ALPHA_VANTAGE_DAILY_CAP - used);
        if (left === 0) return { ok: false, error: 'quota' };
        const etfs = (await etfsToRefresh(userId)).slice(0, Math.min(AV_PULL_MAX, left));
        let refreshed = 0, failed = 0;
        for (const s of etfs) {
            const outcome = await refetchEtfProfile(s);
            if (outcome === 'ok' || outcome === 'no-data') refreshed++;
            else failed++;
        }
        const usedNow = await alphaVantageUsedToday();
        return { ok: true, provider, at, requested: etfs.length, refreshed, failed, usedToday: usedNow, cap: ALPHA_VANTAGE_DAILY_CAP, left: Math.max(0, ALPHA_VANTAGE_DAILY_CAP - usedNow) };
    }
    if (!(await getFinnhubKeys()).length) return { ok: false, error: 'no-key' };
    const [watched, held] = await Promise.all([watchedSymbols(userId), heldSymbols(userId)]);
    const symbols = [...new Set([...watched, ...held])].filter(hasFinnhubQuotes).slice(0, FINNHUB_PULL_MAX);
    const refreshed = await refetchQuotes(symbols);
    return { ok: true, provider: 'finnhub', at, refreshed, symbols: symbols.length };
}
