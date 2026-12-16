import 'server-only';
// R68: user_prefs.watchLayout, read on the server for the first render and written through /api/background
// (saveWatchLayout), never as an automatic server action (see lib/background/registry.ts).
import { connectToDatabase } from '@/database/mongoose';
import { userPrefModel } from '@/database/models/user-pref.model';
import { layoutOrDefault, parseWatchLayout, type WatchLayout } from '@/lib/chart/watch-layout';
import { needsFundamentals, refsNeeded } from '@/lib/chart/layers';
import { parseTemplate, parseTemplates, withTemplate, type WatchTemplate } from '@/lib/chart/watch-tools';
import { readStoredFundamentals } from '@/lib/fundamentals/store';
import type { StoredFundamentals } from '@/lib/fundamentals/series';
import { readWatchData, type WatchData } from '@/lib/chart/store';

const MAX_REFS = 3;

export async function readWatchLayout(userId: string): Promise<WatchLayout> {
    try {
        const db = await connectToDatabase();
        const pref = await userPrefModel(db).findOne({ userId }, { watchLayout: 1 }).lean();
        return layoutOrDefault(pref?.watchLayout);
    } catch {
        return layoutOrDefault(null);
    }
}

export async function writeWatchLayout(userId: string, raw: unknown): Promise<boolean> {
    const layout = parseWatchLayout(raw);
    if (!layout) return false;
    const db = await connectToDatabase();
    await userPrefModel(db).updateOne({ userId }, { $set: { watchLayout: layout } }, { upsert: true });
    return true;
}

/** R69: the reference symbols' data (beta, RS) of the remembered layers, read with the page so the browser asks for
 *  nothing on load. Reading one stores it from then on (R54's "viewed"), so SPY gets stored the first time (B264b). */
export async function readLayerRefs(userId: string, layout: WatchLayout): Promise<WatchData[]> {
    const symbols = refsNeeded(layout.layers).slice(0, MAX_REFS);
    const got = await Promise.all(symbols.map((s) => readWatchData(userId, s).catch(() => null)));
    return got.filter((d): d is WatchData => d !== null);
}

/** R79: the user's chart templates (user_prefs.watchTemplates). */
export async function readWatchTemplates(userId: string): Promise<WatchTemplate[]> {
    try {
        const db = await connectToDatabase();
        const pref = await userPrefModel(db).findOne({ userId }, { watchTemplates: 1 }).lean();
        return parseTemplates(pref?.watchTemplates);
    } catch {
        return [];
    }
}

export type TemplateWrite = { ok: true; templates: WatchTemplate[] } | { ok: false; reason: 'invalid' | 'full' };

/** Saves a template (same name: replaced). A 21st name is refused (B298). */
export async function writeWatchTemplate(userId: string, raw: unknown): Promise<TemplateWrite> {
    const t = parseTemplate(raw);
    if (!t) return { ok: false, reason: 'invalid' };
    const next = withTemplate(await readWatchTemplates(userId), t);
    if (!next) return { ok: false, reason: 'full' };
    const db = await connectToDatabase();
    await userPrefModel(db).updateOne({ userId }, { $set: { watchTemplates: next } }, { upsert: true });
    return { ok: true, templates: next };
}

export async function removeWatchTemplate(userId: string, name: string): Promise<WatchTemplate[]> {
    const next = (await readWatchTemplates(userId)).filter((t) => t.name !== String(name ?? '').trim());
    const db = await connectToDatabase();
    await userPrefModel(db).updateOne({ userId }, { $set: { watchTemplates: next } }, { upsert: true });
    return next;
}

/** R76: the single chart's stock's stored fundamentals, read with the page when a fundamentals layer is ticked. Only
 *  MongoDB: Alpha Vantage is never asked on the page's request (the browser asks /api/background when this is missing
 *  or due). Null for a fund, or when no fundamentals layer is ticked. */
export async function readLayerFundamentals(layout: WatchLayout, data: Pick<WatchData, 'symbol' | 'isFund'> | null | undefined): Promise<StoredFundamentals | null> {
    if (!data || data.isFund || !needsFundamentals(layout.layers)) return null;
    const got = await readStoredFundamentals(data.symbol).catch(() => null);
    return got ? { symbol: data.symbol, ...got } : null;
}
