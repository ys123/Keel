import { NextRequest } from "next/server";
import { getAuthoritativeSession } from "@/lib/better-auth/auth";
import { BACKGROUND, isBackgroundName } from "@/lib/background/registry";
import { fromWire, toWire } from "@/lib/background/wire";
import { isSameOrigin } from "@/lib/http/same-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 16 * 1024;
const MAX_ARGS = 4;

// Every refusal says why in a small JSON body (the client shows the status and logs the reason)
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// The transport for lib/background/client.ts: { name, args } → the named function's result. Only names in
// lib/background/registry.ts; each function checks the user and its input itself, as it did as a server action.
export async function POST(req: NextRequest) {
    // A JSON body from this origin only (a cross-site form can't send JSON; a cross-site fetch carries its Origin)
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return fail(415, "json_only");
    // Same origin as the page the browser is on (its Host), not the address the server listens on: lib/http/same-origin.ts
    if (!isSameOrigin(req.headers)) {
        console.warn(`[background] refused cross-origin call from ${req.headers.get("origin")} (host ${req.headers.get("host")})`);
        return fail(403, "cross_origin");
    }
    const session = await getAuthoritativeSession();
    if (!session?.user) return fail(401, "signed_out");
    const text = await req.text();
    if (text.length > MAX_BODY) return fail(413, "too_large");
    let body: { name?: unknown; args?: unknown } = {};
    try { body = (fromWire(text) as typeof body) ?? {}; } catch { return fail(400, "bad_body"); }
    if (!isBackgroundName(body.name)) return fail(404, "unknown_name");
    if (!Array.isArray(body.args) || body.args.length > MAX_ARGS) return fail(400, "bad_args");
    try {
        const fn = BACKGROUND[body.name] as (...args: unknown[]) => Promise<unknown>;
        const result = await fn(...body.args);
        return new Response(toWire(result), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
    } catch (e) {
        console.error(`[background] ${String(body.name)} failed`, e);
        return fail(500, "failed");
    }
}
