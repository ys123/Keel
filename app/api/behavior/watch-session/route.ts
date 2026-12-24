import { isSameOrigin } from '@/lib/http/same-origin';
import { NextRequest } from "next/server";
import { getAuthoritativeSession } from "@/lib/better-auth/auth";
import { connectToDatabase } from "@/database/mongoose";
import { behaviorEventModel } from "@/database/models/behavior-event.model";
import { isRateLimited } from "@/lib/rate-limit";
import { parseWatchSession } from "@/lib/watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 1024;

// R30: one row per stretch of time on /market or a stock page's watch view, sent with navigator.sendBeacon when the
// page is left or goes to the background (a server action can't run while a page unloads). First-party only.
export async function POST(req: NextRequest) {
    if (!isSameOrigin(req.headers)) return new Response(null, { status: 403 });
    const session = await getAuthoritativeSession();
    if (!session?.user) return new Response(null, { status: 401 });
    // The beacon sends a JSON blob. A cross-site HTML form can only send form or text bodies, so this also keeps such
    // a form from writing sessions with a signed-in visitor's cookie (on top of the SameSite cookie)
    if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return new Response(null, { status: 415 });
    const text = await req.text();
    if (text.length > MAX_BODY) return new Response(null, { status: 413 });
    let body: unknown = null;
    try { body = JSON.parse(text); } catch { /* answered below */ }
    const parsed = parseWatchSession(body, Date.now());
    if (!parsed) return new Response(null, { status: 400 });
    // Switching tabs back and forth sends one beacon each time; this only stops a runaway loop
    if (await isRateLimited(`watch-session:user:${session.user.id}`, 120, 3600)) return new Response(null, { status: 429 });
    const db = await connectToDatabase();
    await behaviorEventModel(db).create({ userId: session.user.id, type: 'watch_session', at: parsed.startedAt, path: parsed.path, data: { seconds: parsed.seconds, mode: parsed.mode, ...(parsed.fullscreen ? { fullscreen: true } : {}) } });
    return new Response(null, { status: 204 });
}
