'use server';

import { requireUserId, requireUserIdForRead } from '@/lib/better-auth/auth';
import { isRateLimited } from '@/lib/rate-limit';
import { clearDrawings, readDrawings, removeDrawing, writeDrawing, type DrawingWrite } from '@/lib/chart/drawings-store';
import type { Drawing } from '@/lib/chart/drawings';

// R70: the watch chart's drawings, over /api/background (never a server action from the page). Each is started by a
// click or a drag on the chart; a page view reads its symbol's drawings on the server.
const WRITE_LIMIT = { max: 1200, windowS: 3600 };

export async function getWatchDrawings(symbol: string): Promise<Drawing[]> {
    const userId = await requireUserIdForRead();
    if (await isRateLimited(`watch-drawings:read:${userId}`, 120, 600)) return [];
    return readDrawings(userId, symbol);
}

export async function saveWatchDrawing(drawing: unknown): Promise<DrawingWrite> {
    const userId = await requireUserId();
    if (await isRateLimited(`watch-drawings:write:${userId}`, WRITE_LIMIT.max, WRITE_LIMIT.windowS)) return { ok: false, reason: 'invalid' };
    return writeDrawing(userId, drawing);
}

export async function deleteWatchDrawing(id: string): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    if (await isRateLimited(`watch-drawings:write:${userId}`, WRITE_LIMIT.max, WRITE_LIMIT.windowS)) return { ok: false };
    return { ok: await removeDrawing(userId, id) };
}

export async function clearWatchDrawings(symbol: string): Promise<{ ok: boolean; removed: number }> {
    const userId = await requireUserId();
    if (await isRateLimited(`watch-drawings:write:${userId}`, WRITE_LIMIT.max, WRITE_LIMIT.windowS)) return { ok: false, removed: 0 };
    return { ok: true, removed: await clearDrawings(userId, symbol) };
}
