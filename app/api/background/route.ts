import { NextRequest } from "next/server";
import { getSession } from "@/lib/better-auth/auth";
import { BACKGROUND, isBackgroundName } from "@/lib/background/registry";
import { fromWire, toWire } from "@/lib/background/wire";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 16 * 1024;
const MAX_ARGS = 4;

// The transport for lib/background/client.ts: { name, args } → the named function's result. Only names in
// lib/background/registry.ts; each function checks the user and its input itself, as it did as a server action.
export async function POST(req: NextRequest) {
    // A JSON body from this origin only (a cross-site form can't send JSON; a cross-site fetch carries its Origin)
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return new Response(null, { status: 415 });
    const origin = req.headers.get("origin");
    if (origin && origin !== req.nextUrl.origin) return new Response(null, { status: 403 });
    const session = await getSession();
    if (!session?.user) return new Response(null, { status: 401 });
    const text = await req.text();
    if (text.length > MAX_BODY) return new Response(null, { status: 413 });
    let body: { name?: unknown; args?: unknown } = {};
    try { body = (fromWire(text) as typeof body) ?? {}; } catch { return new Response(null, { status: 400 }); }
    if (!isBackgroundName(body.name) || !Array.isArray(body.args) || body.args.length > MAX_ARGS) return new Response(null, { status: 400 });
    try {
        const fn = BACKGROUND[body.name] as (...args: unknown[]) => Promise<unknown>;
        const result = await fn(...body.args);
        return new Response(toWire(result), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
    } catch {
        return new Response(null, { status: 500 });
    }
}
