import 'server-only';
// R70: watch_drawings, per user and symbol. A text note is also a behavior_events row (watch_note, ref = the
// drawing's id) so the review page lists it; changing or deleting the text changes or deletes that row too.
import { connectToDatabase } from '@/database/mongoose';
import { watchDrawingModel } from '@/database/models/watch-drawing.model';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { MAX_DRAWINGS, parseDrawing, type Drawing } from '@/lib/chart/drawings';
import { parseView } from '@/lib/chart/watch-url';

const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;

const toDrawing = (r: { drawingId: string; symbol: string; kind: string; basis: string; points: { time: string; price: number }[]; text?: string; style?: { color?: string } }): Drawing | null =>
    parseDrawing({ id: r.drawingId, symbol: r.symbol, kind: r.kind, basis: r.basis, points: r.points.map((p) => ({ time: p.time, price: p.price })), text: r.text, style: r.style });

export async function readDrawings(userId: string, rawSymbol: string): Promise<Drawing[]> {
    const symbol = String(rawSymbol ?? '').trim().toUpperCase();
    if (!SYMBOL.test(symbol)) return [];
    try {
        const db = await connectToDatabase();
        const rows = await watchDrawingModel(db).find({ userId, symbol }).sort({ createdAt: 1 }).limit(MAX_DRAWINGS).lean();
        return rows.map(toDrawing).filter((d): d is Drawing => d !== null);
    } catch {
        return [];
    }
}

export type DrawingWrite = { ok: true } | { ok: false; reason: 'invalid' | 'full' };

/** Creates or replaces one drawing. A new one past the 200th of this symbol is refused (B272). */
export async function writeDrawing(userId: string, raw: unknown, now = new Date()): Promise<DrawingWrite> {
    const d = parseDrawing(raw);
    if (!d) return { ok: false, reason: 'invalid' };
    const db = await connectToDatabase();
    const Drawings = watchDrawingModel(db);
    const existing = await Drawings.findOne({ userId, drawingId: d.id }, { symbol: 1 }).lean();
    if (existing && existing.symbol !== d.symbol) return { ok: false, reason: 'invalid' };
    if (!existing && (await Drawings.countDocuments({ userId, symbol: d.symbol })) >= MAX_DRAWINGS) return { ok: false, reason: 'full' };
    await Drawings.updateOne(
        { userId, drawingId: d.id },
        { $set: { symbol: d.symbol, kind: d.kind, basis: d.basis, points: d.points, text: d.text, style: d.style }, $setOnInsert: { userId, drawingId: d.id } },
        { upsert: true },
    );
    if (d.kind === 'text') {
        // R80: the view it was written in, kept from the first save (editing the text later doesn't move it)
        const view = parseView((raw as { view?: unknown } | null)?.view);
        await behaviorEventModel(db).updateOne(
            { userId, type: 'watch_note', ref: d.id },
            {
                $set: { 'data.symbol': d.symbol, 'data.time': d.points[0].time, 'data.text': d.text },
                $setOnInsert: { userId, type: 'watch_note', ref: d.id, at: now, ...(view ? { 'data.view': view } : {}) },
            },
            { upsert: true },
        );
    }
    return { ok: true };
}

export async function removeDrawing(userId: string, id: string): Promise<boolean> {
    if (typeof id !== 'string' || id.length > 40) return false;
    const db = await connectToDatabase();
    const res = await watchDrawingModel(db).deleteOne({ userId, drawingId: id });
    await behaviorEventModel(db).deleteOne({ userId, type: 'watch_note', ref: id });
    return res.deletedCount > 0;
}

/** "Clear all" for one symbol (the browser asks twice first). */
export async function clearDrawings(userId: string, rawSymbol: string): Promise<number> {
    const symbol = String(rawSymbol ?? '').trim().toUpperCase();
    if (!SYMBOL.test(symbol)) return 0;
    const db = await connectToDatabase();
    const Drawings = watchDrawingModel(db);
    const ids = (await Drawings.find({ userId, symbol }, { drawingId: 1 }).lean()).map((r) => r.drawingId);
    await Drawings.deleteMany({ userId, symbol });
    if (ids.length) await behaviorEventModel(db).deleteMany({ userId, type: 'watch_note', ref: { $in: ids } });
    return ids.length;
}
