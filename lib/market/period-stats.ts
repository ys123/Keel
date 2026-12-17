import 'server-only';
// R73: market_period_stats, the grid's table. Each stored symbol's returns, distance from the high, drawdown,
// volatility and volume change for every grid range, worked out once from its daily bars (lib/chart/grid.ts
// symbolStats) and read by the grid's paging and sorting instead of the bars. Brought up to date after the nightly
// sync-bars (only symbols with a newer bar, or a withholding rate in use that has no numbers yet) and as a grid source's
// symbols are filled (lib/market/grid.ts).

import { connectToDatabase } from '@/database/mongoose';
import { marketDailyBarModel } from '@/database/models/market-daily-bar.model';
import { marketPeriodStatsModel } from '@/database/models/market-period-stats.model';
import { userPrefModel } from '@/database/models/user-pref.model';
import { DEFAULT_WITHHOLDING, validWithholding } from '@/lib/chart/series';
import { symbolStats, wKey, type StatsBar } from '@/lib/chart/grid';
import { getStoredLatest, getStoredSymbols } from '@/lib/market/daily-bars';

/** Symbols worked out at once (each reads up to ten years of bars). */
export const STATS_CONCURRENCY = 4;

/** The withholding rates the after-tax numbers are kept for: every account's (Profile), and the default. */
export async function withholdingRatesInUse(): Promise<number[]> {
    const rates = new Set<number>([DEFAULT_WITHHOLDING]);
    try {
        const db = await connectToDatabase();
        const raw = (await userPrefModel(db).distinct('withholdingRate')) as unknown[];
        for (const r of raw) {
            const w = validWithholding(r);
            if (w !== null) rates.add(w);
        }
    } catch { /* the default only */ }
    return [...rates].sort();
}

/** One symbol's numbers from its stored bars, written to market_period_stats. false when it has fewer than two bars. */
export async function updateSymbolStats(symbol: string, rates: readonly number[]): Promise<boolean> {
    const db = await connectToDatabase();
    const rows = (await marketDailyBarModel(db)
        .find({ symbol }, { _id: 0, date: 1, open: 1, high: 1, low: 1, close: 1, divCash: 1, splitFactor: 1, volume: 1 })
        .sort({ date: 1 })
        .lean()) as unknown as StatsBar[];
    const stats = symbolStats(rows.map((r) => ({ ...r, divCash: r.divCash || 0, splitFactor: r.splitFactor || 1 })), rates);
    if (!stats) return false;
    await marketPeriodStatsModel(db).updateOne({ symbol }, { $set: { ...stats, updatedAt: new Date() } }, { upsert: true });
    return true;
}

export type StatsRun = { checked: number; updated: number; failed: number };

let running: Promise<StatsRun> | null = null;
// A full run (every stored symbol) asked for while one is going: at most one waits behind it. scripts/backfill-volume.mjs
// calls sync-bars every few seconds, and each call asks for a full run: without this the chain grew by one run per call.
let queuedFull: Promise<StatsRun> | null = null;

/**
 * Brings the table up to date: a symbol whose newest stored bar is newer than its numbers, or that lacks a rate in
 * use, is worked out again; the rest is left alone (incremental). `symbols`: only these (a grid source being filled);
 * default every stored symbol (after sync-bars). One run at a time; a second call waits for it and then runs too.
 */
export function updatePeriodStats(symbols?: readonly string[]): Promise<StatsRun> {
    if (!symbols && queuedFull) return queuedFull;
    const go = () => {
        if (!symbols) queuedFull = null;
        return updateOnce(symbols);
    };
    const next = (running ?? Promise.resolve(null)).then(go, go).finally(() => { if (running === next) running = null; });
    running = next;
    if (!symbols) queuedFull = next;
    return next;
}

async function updateOnce(only?: readonly string[]): Promise<StatsRun> {
    const out: StatsRun = { checked: 0, updated: 0, failed: 0 };
    try {
        const [list, rates] = await Promise.all([only ? Promise.resolve([...only]) : getStoredSymbols(), withholdingRatesInUse()]);
        if (!list.length) return out;
        const db = await connectToDatabase();
        const [latest, have] = await Promise.all([
            getStoredLatest(list, { count: false }),
            marketPeriodStatsModel(db).find({ symbol: { $in: list } }, { _id: 0, symbol: 1, asOf: 1, byW: 1 }).lean(),
        ]);
        const known = new Map(have.map((s) => [s.symbol, s]));
        const keys = rates.map(wKey);
        const todo = list.filter((s) => {
            const bar = latest[s];
            if (!bar) return false;
            const st = known.get(s);
            return !st || st.asOf < bar.date || keys.some((k) => !st.byW || !(k in st.byW));
        });
        out.checked = list.length;
        let next = 0;
        const work = async () => {
            while (next < todo.length) {
                const s = todo[next++];
                try {
                    if (await updateSymbolStats(s, rates)) out.updated++;
                } catch (e) {
                    out.failed++;
                    console.warn('[period-stats] failed', s, e instanceof Error ? e.message : e);
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(STATS_CONCURRENCY, todo.length) }, work));
        if (!only) console.log(`[period-stats] checked=${out.checked} updated=${out.updated} failed=${out.failed}`);
    } catch (e) {
        console.warn('[period-stats] run failed', e instanceof Error ? e.message : e);
    }
    return out;
}

// Tests only
export function resetPeriodStatsState() {
    running = null;
    queuedFull = null;
}
