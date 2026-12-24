import { NextRequest, NextResponse } from "next/server";
import { getAuthoritativeSession } from "@/lib/better-auth/auth";
import { getWatchlistData } from "@/lib/actions/finnhub.actions";
import { isRateLimited } from "@/lib/rate-limit";
import { MAX_LIST_SYMBOLS } from "@/lib/watchlist-lists";

export const dynamic = "force-dynamic";

const SYMBOL_PATTERN = /^[A-Z0-9.:\-]{1,20}$/;

// R65: quotes, names, logos and market caps for the watchlist rows on screen, asked for by the browser after the rows
// (from the database) are already shown. Same shared Finnhub cache as the page used to wait for; signed-in only, capped.
export async function GET(req: NextRequest) {
    const session = await getAuthoritativeSession();
    if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const symbols = [...new Set(
        (req.nextUrl.searchParams.get("symbols") ?? "")
            .split(",")
            .map((s) => s.trim().toUpperCase())
            .filter((s) => SYMBOL_PATTERN.test(s)),
    )].slice(0, MAX_LIST_SYMBOLS);
    if (!symbols.length) return NextResponse.json([]);

    // Two Finnhub calls a symbol (quote + profile) when the cache is cold
    if (await isRateLimited(`watchlist-rows:user:${session.user.id}`, 600, 60, symbols.length * 2)) {
        return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }

    const started = Date.now();
    const rows = await getWatchlistData(symbols);
    console.log(`[watchlist] enrich rows=${rows.length} ms=${Date.now() - started}`);
    return NextResponse.json(rows, { headers: { "Cache-Control": "private, max-age=5" } });
}
