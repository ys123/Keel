import 'server-only';
// What the Profile data-sources card shows about market data: the storage rule in force (R54) and, for each stored symbol, the newest stored
// Tiingo bar and whether it is current; when each source (Tiingo, Finnhub, Alpha Vantage) last answered; and how
// many Tiingo requests the server made in the last hour and day (acceptance A4), kept across restarts in
// provider_events (R3). Reading it makes no requests to the sources.

import { connectToDatabase } from '@/database/mongoose';
import { providerEventModel } from '@/database/models/provider-event.model';
import { marketBarStatusModel } from '@/database/models/market-bar-status.model';
import { marketDailyBarModel } from '@/database/models/market-daily-bar.model';
import { getStoreState } from '@/lib/market/daily-bars';
import { assessFreshness } from '@/lib/market/freshness';
import { listStoredSymbolsFor, type StoredSymbolsPage, type StoredSymbolsQuery } from '@/lib/market/stored-symbols';
import { getProviderHealth, type DataProvider, type ProviderHealth } from '@/lib/market/provider-health';
import { getTiingoUsage, restoreTiingoBudget } from '@/lib/market/tiingo';
import type { TiingoPlan } from '@/lib/tiingo-plan';
import { envApiKey, readStoredKey, tiingoCredentialsFor } from '@/lib/secrets/api-keys';

export type { BarFailure, SymbolDataStatus, StoredSymbolsPage } from '@/lib/market/stored-symbols';

export type StorageSummary = {
    plan: TiingoPlan;
    cap: number;
    /** Symbols with bars in the store: kept up to date plus paused. */
    stored: number;
    /** Of the ones kept up to date, how many already have the last complete session. */
    updatedToday: number;
    /** The cap is reached: a new symbol is shown but not stored. */
    full: boolean;
};

/** R72: how much room the stored bars take: market_daily_bars' rows, and the database's storage and index sizes
 *  (db.stats()). Read-only, cached an hour. */
export type StorageUsage = { docs: number; storageBytes: number; indexBytes: number; warn: boolean; at: string };

/** R72: above this the data-sources table asks to check the router's free disk space. */
export const STORAGE_WARN_BYTES = 3 * 1024 ** 3;
const USAGE_TTL_MS = 3600_000;
let usageCache: { value: StorageUsage | null; until: number } | null = null;

export async function getStorageUsage(now = Date.now()): Promise<StorageUsage | null> {
    if (usageCache && usageCache.until > now) return usageCache.value;
    let value: StorageUsage | null = null;
    try {
        const db = await connectToDatabase();
        const [docs, stats] = await Promise.all([
            marketDailyBarModel(db).estimatedDocumentCount(),
            db.connection.db!.stats() as Promise<{ storageSize?: number; indexSize?: number }>,
        ]);
        const storageBytes = Number(stats.storageSize) || 0;
        const indexBytes = Number(stats.indexSize) || 0;
        value = { docs, storageBytes, indexBytes, warn: storageBytes + indexBytes > STORAGE_WARN_BYTES, at: new Date(now).toISOString() };
    } catch {
        value = null;
    }
    usageCache = { value, until: now + (value ? USAGE_TTL_MS : 5 * 60_000) };
    return value;
}

/** Tests only */
export function resetStorageUsage() { usageCache = null; }

type KeySource = 'user' | 'server' | 'none';

export type MarketDataStatus = {
    checkedAt: string;
    expected: string; // last complete session
    /** R62: the stored symbols, one page (20) at a time, with the category counts; more pages via listStoredSymbols */
    bars: StoredSymbolsPage;
    storage: StorageSummary;
    health: Record<DataProvider, ProviderHealth>;
    tiingoUsage: { hour: number; day: number; hourlyBudget: number; dailyBudget: number; plan: TiingoPlan };
    keys: { tiingo: KeySource; alphavantage: KeySource; finnhub: KeySource };
    /** R64: when the daily-bar fill (router crontab → /api/market/sync-bars) last ran; null = never in the last 30 days. A "Pull now" run doesn't count. */
    lastFillRunAt: string | null;
    lastFillRunFailed?: boolean;
    /** R72: storage taken by the stored bars; null when the database didn't say. */
    usage: StorageUsage | null;
};

async function lastFillRun() {
    try {
        const db = await connectToDatabase();
        const row = await providerEventModel(db).findOne({ provider: 'tiingo', job: 'sync-bars', trigger: { $exists: false } }, { at: 1, ok: 1, _id: 0 }).sort({ at: -1 }).lean();
        return row ? { at: new Date(row.at).toISOString(), failed: row.ok === false } : null;
    } catch {
        return null;
    }
}

async function keySource(userId: string, provider: 'tiingo' | 'alphavantage' | 'finnhub'): Promise<KeySource> {
    const stored = await readStoredKey(userId, provider).catch(() => ({ state: 'none' as const }));
    return stored.state === 'ok' ? 'user' : envApiKey(provider) ? 'server' : 'none';
}

async function updatedToday(symbols: string[], expected: string): Promise<number> {
    if (!symbols.length) return 0;
    try {
        const db = await connectToDatabase();
        return await marketBarStatusModel(db).countDocuments({ symbol: { $in: symbols }, lastDate: { $gte: expected } });
    } catch {
        return 0;
    }
}

export async function getMarketDataStatus(userId: string, query: StoredSymbolsQuery = {}): Promise<MarketDataStatus> {
    const now = new Date();
    const expected = assessFreshness(null, now).expected;
    const [{ page: bars, state }, fresh, tiingo, alphavantage, finnhub, health, , plan, lastFillRunAt, usage] = await Promise.all([
        listStoredSymbolsFor(userId, query, now),
        getStoreState().then((st) => updatedToday([...st.stored.keys()], expected)),
        keySource(userId, 'tiingo'),
        keySource(userId, 'alphavantage'),
        keySource(userId, 'finnhub'),
        getProviderHealth(),
        restoreTiingoBudget(),
        tiingoCredentialsFor(userId).then((c) => c.plan, () => 'starter' as const),
        lastFillRun(),
        // R72's storage usage, read beside the rest (it was awaited after them, adding db.stats() to every cold render)
        getStorageUsage(),
    ]);
    const storage: StorageSummary = {
        plan: state.plan,
        cap: state.cap,
        stored: state.stored.size + state.paused.length,
        updatedToday: fresh,
        full: state.stored.size >= state.cap,
    };
    return {
        checkedAt: now.toISOString(),
        expected,
        bars,
        storage,
        health,
        tiingoUsage: getTiingoUsage(Date.now(), plan),
        keys: { tiingo, alphavantage, finnhub },
        lastFillRunAt: lastFillRunAt?.at ?? null,
        lastFillRunFailed: lastFillRunAt?.failed ?? false,
        usage,
    };
}
