import 'server-only';
// R76: `fundamental_series`, one document per stock. A page view only reads it (readStoredFundamentals: MongoDB, never
// Alpha Vantage). Alpha Vantage is asked only by loadFundamentals, which /api/background calls when the user ticks a
// fundamentals layer (or the watch chart opens with one ticked and nothing stored yet), and only when the stored copy is
// over a week old (B290). One request round per symbol at a time.

import { connectToDatabase } from '@/database/mongoose';
import { fundamentalSeriesModel } from '@/database/models/fundamental-series.model';
import { fetchFundamentalBodies } from '@/lib/actions/fundamentals.actions';
import { isUsEtp } from '@/lib/actions/finnhub.actions';
import { buildFundamentals, isFresh, type FundamentalSeries, type FundamentalsResult } from '@/lib/fundamentals/series';

const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;
// After a failure the old series stays; the next try waits this long (quota resets at midnight New York, so an hour)
const RETRY_MS: Record<'quota' | 'failed', number> = { quota: 3600_000, failed: 3600_000 };

type Stored = { series: FundamentalSeries | null; status: string; fetchedAt: Date; retryAt: Date | null };

async function readDoc(symbol: string): Promise<Stored | null> {
    const db = await connectToDatabase();
    const doc = await fundamentalSeriesModel(db).findOne({ symbol }).lean();
    if (!doc) return null;
    const has = doc.eps?.length || doc.revenue?.length || doc.shares?.length;
    const series: FundamentalSeries | null = has
        ? { symbol, eps: doc.eps ?? [], revenue: doc.revenue ?? [], shares: doc.shares ?? [], fetchedAt: new Date(doc.fetchedAt).toISOString() }
        : null;
    return { series, status: doc.status, fetchedAt: new Date(doc.fetchedAt), retryAt: doc.retryAt ? new Date(doc.retryAt) : null };
}

const toResult = (s: Stored): FundamentalsResult =>
    s.series ? { ok: true, series: s.series } : { ok: false, reason: s.status === 'no-data' ? 'no-data' : s.status === 'quota' ? 'quota' : 'failed' };

/** What is stored for `symbol` (no outside request), and whether it is due for a refresh. Null: nothing stored. */
export async function readStoredFundamentals(symbol: string, now = Date.now()): Promise<{ result: FundamentalsResult; due: boolean } | null> {
    const sym = symbol.toUpperCase();
    if (!SYMBOL.test(sym)) return null;
    const s = await readDoc(sym).catch(() => null);
    if (!s) return null;
    return { result: toResult(s), due: isDue(s, now) };
}

function isDue(s: Stored, now: number) {
    if (s.retryAt && s.retryAt.getTime() > now) return false;
    if (s.status === 'ok' || s.status === 'no-data') return !isFresh(s.fetchedAt, now);
    return true; // a failure whose retry time has passed
}

const inFlight = new Map<string, Promise<FundamentalsResult>>();

/** The series for `symbol`: the stored one while under a week old, else asked of Alpha Vantage and stored. */
export async function loadFundamentals(symbol: string, now = () => Date.now()): Promise<FundamentalsResult> {
    const sym = symbol.toUpperCase();
    if (!SYMBOL.test(sym)) return { ok: false, reason: 'no-data' };
    const pending = inFlight.get(sym);
    if (pending) return pending;
    const run = (async (): Promise<FundamentalsResult> => {
        const stored = await readDoc(sym);
        if (stored && !isDue(stored, now())) return toResult(stored);
        if (await isUsEtp(sym).catch(() => false)) return { ok: false, reason: 'fund' };
        const got = await fetchFundamentalBodies(sym);
        const db = await connectToDatabase();
        const model = fundamentalSeriesModel(db);
        if (!got.ok) {
            if (got.error === 'no-key') return stored ? toResult(stored) : { ok: false, reason: 'no-key' };
            if (got.error === 'no-data' || got.error === 'plan') {
                await model.updateOne({ symbol: sym }, { $set: { status: 'no-data', fetchedAt: new Date(now()), retryAt: null }, $setOnInsert: { eps: [], revenue: [], shares: [] } }, { upsert: true });
                return stored?.series ? { ok: true, series: stored.series } : { ok: false, reason: 'no-data' };
            }
            const kind = got.error === 'quota' || got.error === 'burst' ? 'quota' : 'failed';
            // keep what was there; try again later
            await model.updateOne(
                { symbol: sym },
                { $set: { retryAt: new Date(now() + RETRY_MS[kind]), ...(stored ? {} : { status: kind, fetchedAt: new Date(now()) }) }, $setOnInsert: { eps: [], revenue: [], shares: [] } },
                { upsert: true },
            );
            return stored?.series ? { ok: true, series: stored.series } : { ok: false, reason: kind };
        }
        const at = new Date(now());
        const series = buildFundamentals(sym, got.bodies, at.toISOString());
        if (!series) {
            await model.updateOne({ symbol: sym }, { $set: { status: 'no-data', fetchedAt: at, retryAt: null }, $setOnInsert: { eps: [], revenue: [], shares: [] } }, { upsert: true });
            return { ok: false, reason: 'no-data' };
        }
        await model.updateOne({ symbol: sym }, { $set: { eps: series.eps, revenue: series.revenue, shares: series.shares, status: 'ok', fetchedAt: at, retryAt: null } }, { upsert: true });
        return { ok: true, series };
    })().finally(() => inFlight.delete(sym));
    inFlight.set(sym, run);
    return run;
}
