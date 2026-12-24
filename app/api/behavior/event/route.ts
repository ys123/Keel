import { isSameOrigin } from '@/lib/http/same-origin';
import { NextRequest } from "next/server";
import { getAuthoritativeSession } from "@/lib/better-auth/auth";
import { recordPageView } from "@/lib/actions/behavior.actions";
import { recordViewSwitch } from "@/lib/actions/chart.actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 512;

// Page views and decision/watch switches for the review page, sent with navigator.sendBeacon (lib/beacon.ts).
// 2026-12-13: these used to be server actions called from a click or a navigation. A server action goes through the
// App Router's queue and can make it refresh the page it was called on; started next to a navigation, that refresh
// raced the navigation and left it hanging (tabs and cards that "don't respond"). A beacon never touches the router.
// The two functions keep their own checks (signed-in user, path/symbol shape, repeat windows).
export async function POST(req: NextRequest) {
    if (!isSameOrigin(req.headers)) return new Response(null, { status: 403 });
    const session = await getAuthoritativeSession();
    if (!session?.user) return new Response(null, { status: 401 });
    // A JSON blob only: a cross-site HTML form can't send one (same rule as /api/behavior/watch-session)
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return new Response(null, { status: 415 });
    const text = await req.text();
    if (text.length > MAX_BODY) return new Response(null, { status: 413 });
    let body: { type?: unknown; path?: unknown; symbol?: unknown; to?: unknown } = {};
    try { body = JSON.parse(text) ?? {}; } catch { return new Response(null, { status: 400 }); }
    if (body.type === "page_view" && typeof body.path === "string") await recordPageView(body.path);
    else if (body.type === "view_switch" && typeof body.symbol === "string" && typeof body.to === "string") await recordViewSwitch(body.symbol, body.to);
    else return new Response(null, { status: 400 });
    return new Response(null, { status: 204 });
}
