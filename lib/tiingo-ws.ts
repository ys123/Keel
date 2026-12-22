// Tiingo's IEX WebSocket (wss://api.tiingo.com/iex): message builders and the parser for what it sends.
// Pure functions, covered by tests; the connection lives in lib/market/tiingo-stream.ts.
//
// thresholdLevel 6 streams Tiingo's own reference price (data = [date, ticker, price]) and is the level a free
// account gets without signing IEX's market data agreement. 5 (every trade plus major quote changes) and 0 (every
// quote) need that agreement; their rows are ["T"|"Q"|"B", date, nanoseconds, ticker, bidSize, bidPrice, mid,
// askPrice, askSize, lastPrice, lastSize, halted, afterHours, ...]. The parser reads both.

export const TIINGO_WS_URL = 'wss://api.tiingo.com/iex';

export type TiingoWsThreshold = 0 | 5 | 6;

export function tiingoWsThreshold(value: string | undefined): TiingoWsThreshold {
    const n = Number(value);
    return n === 0 || n === 5 ? n : 6;
}

// The first subscribe opens a subscription; later ones name its id to add tickers to it.
export function subscribeMessage(apiKey: string, tickers: string[], thresholdLevel: TiingoWsThreshold, subscriptionId?: number) {
    return JSON.stringify({
        eventName: 'subscribe',
        authorization: apiKey,
        eventData: {
            thresholdLevel,
            tickers: tickers.map((t) => t.toLowerCase()),
            ...(subscriptionId !== undefined ? { subscriptionId } : {}),
        },
    });
}

export function unsubscribeMessage(apiKey: string, tickers: string[], subscriptionId: number) {
    return JSON.stringify({
        eventName: 'unsubscribe',
        authorization: apiKey,
        eventData: { subscriptionId, tickers: tickers.map((t) => t.toLowerCase()) },
    });
}

export type TiingoWsEvent =
    | { kind: 'price'; ticker: string; price: number; t: number } // ticker upper case, as tiingoTicker() makes it; t in unix seconds
    | { kind: 'subscribed'; subscriptionId: number }
    | { kind: 'heartbeat' }
    | { kind: 'error'; message: string; auth: boolean };

type Envelope = {
    messageType?: string;
    service?: string;
    data?: unknown;
    response?: { code?: number; message?: string };
};

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
const seconds = (iso: unknown) => {
    const ms = typeof iso === 'string' ? Date.parse(iso) : NaN;
    return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
};

// One price update from an "A" row, or null for rows that carry none (trade breaks, quotes without a mid).
function priceFromRow(row: unknown[]): TiingoWsEvent | null {
    const kind = row[0];
    if (kind === 'T' || kind === 'Q' || kind === 'B') {
        if (kind === 'B') return null;
        const ticker = typeof row[3] === 'string' ? row[3].toUpperCase() : '';
        const price = kind === 'T' ? row[9] : row[6];
        const t = seconds(row[1]);
        return ticker && positive(price) && t !== null ? { kind: 'price', ticker, price, t } : null;
    }
    // thresholdLevel 6: [date, ticker, referencePrice]
    const ticker = typeof row[1] === 'string' ? row[1].toUpperCase() : '';
    const t = seconds(row[0]);
    return ticker && positive(row[2]) && t !== null ? { kind: 'price', ticker, price: row[2], t } : null;
}

export function parseTiingoWsMessage(raw: unknown): TiingoWsEvent | null {
    let msg: Envelope;
    try {
        msg = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Envelope;
    } catch {
        return null;
    }
    if (!msg || typeof msg !== 'object') return null;
    const code = msg.response?.code;
    const text = msg.response?.message ?? '';
    if (msg.messageType === 'E' || (typeof code === 'number' && code >= 400)) {
        return { kind: 'error', message: text || 'error', auth: code === 401 || code === 403 || /auth|token|permission|entitle/i.test(text) };
    }
    if (msg.messageType === 'H') return { kind: 'heartbeat' };
    if (msg.messageType === 'I') {
        const id = (msg.data as { subscriptionId?: unknown })?.subscriptionId;
        return typeof id === 'number' ? { kind: 'subscribed', subscriptionId: id } : null;
    }
    if (msg.messageType === 'A' && Array.isArray(msg.data)) return priceFromRow(msg.data);
    return null;
}
