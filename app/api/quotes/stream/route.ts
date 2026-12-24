import { NextRequest } from "next/server";
import { getAuthoritativeSession } from "@/lib/better-auth/auth";
import { getLiveQuotes } from "@/lib/actions/finnhub.actions";
import { isRateLimited } from "@/lib/rate-limit";
import { hasFinnhubCompanyData } from "@/lib/markets";
import { getApiKey } from "@/lib/secrets/api-keys";
import { listenToTiingo, type StreamPrice } from "@/lib/market/tiingo-stream";
import { tiingoTicker } from "@/lib/tiingo";
import { MAX_LIST_SYMBOLS } from "@/lib/watchlist-lists";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SYMBOL_PATTERN = /^[A-Z0-9.:\-]{1,20}$/;
// Prices are batched: at most one event a second per page, however busy the feed
const FLUSH_MS = 1000;
const PING_MS = 20_000;

type StreamQuote = { c: number; d?: number; dp?: number; pc?: number; t: number };

// Live prices from Tiingo's IEX WebSocket as Server-Sent Events, for US symbols on screen. The page keeps its
// usual quotes and lays these over them. 204 (no key, nothing streamable) tells EventSource not to reconnect,
// so the page just keeps polling.
export async function GET(req: NextRequest) {
    const session = await getAuthoritativeSession();
    if (!session?.user) return new Response("Unauthorized", { status: 401 });

    const symbols = [...new Set(
        (req.nextUrl.searchParams.get("symbols") ?? "")
            .split(",")
            .map((s) => s.trim().toUpperCase())
            .filter((s) => SYMBOL_PATTERN.test(s) && hasFinnhubCompanyData(s) && tiingoTicker(s)),
    )].slice(0, MAX_LIST_SYMBOLS);
    if (!symbols.length) return new Response(null, { status: 204 });

    const apiKey = await getApiKey("tiingo");
    if (!apiKey) return new Response(null, { status: 204 });

    // A reconnecting page opens one stream per page view; this only stops a runaway loop
    if (await isRateLimited(`quotes-stream:user:${session.user.id}`, 60, 60)) {
        return new Response("Too many requests", { status: 429 });
    }

    // Previous closes for the day change, from the shared quote cache (no extra Finnhub calls in practice)
    const initial = await getLiveQuotes(symbols).catch(() => ({} as Awaited<ReturnType<typeof getLiveQuotes>>));
    const prevClose = new Map(symbols.map((s) => [s, initial[s]?.pc ?? 0]));
    const symbolFor = new Map(symbols.map((s) => [tiingoTicker(s)!, s]));

    const encoder = new TextEncoder();
    let stop = () => {};
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            let pending: Record<string, StreamQuote> = {};
            let closed = false;
            const write = (text: string) => {
                if (closed) return;
                try {
                    controller.enqueue(encoder.encode(text));
                } catch {
                    stop();
                }
            };
            const flush = setInterval(() => {
                if (!Object.keys(pending).length) return;
                write(`event: quotes\ndata: ${JSON.stringify(pending)}\n\n`);
                pending = {};
            }, FLUSH_MS);
            const ping = setInterval(() => write(`: ping\n\n`), PING_MS);

            const onPrice = (p: StreamPrice) => {
                const symbol = symbolFor.get(p.ticker);
                if (!symbol) return;
                const pc = prevClose.get(symbol) || 0;
                pending[symbol] = pc
                    ? { c: p.price, pc, d: p.price - pc, dp: ((p.price - pc) / pc) * 100, t: p.t }
                    : { c: p.price, t: p.t };
            };
            const onStatus = (status: "up" | "down") => write(`event: status\ndata: ${JSON.stringify(status)}\n\n`);

            const unlisten = listenToTiingo(apiKey, [...symbolFor.keys()], onPrice, onStatus);
            stop = () => {
                if (closed) return;
                closed = true;
                clearInterval(flush);
                clearInterval(ping);
                unlisten();
                try { controller.close(); } catch { /* already closed */ }
            };
            write(`retry: 30000\n\n`);
            // A page that left before the stream started never fires "abort": stop at once instead of leaking a listener
            if (req.signal.aborted) stop();
            else req.signal.addEventListener("abort", () => stop(), { once: true });
        },
        cancel() {
            stop();
        },
    });

    return new Response(body, {
        headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
        },
    });
}
