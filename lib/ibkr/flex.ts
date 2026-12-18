// IBKR Flex Web Service client (R10, requirements §8.3). Two steps: SendRequest (token + Query ID, v=3) answers a
// ReferenceCode; GetStatement (token + ReferenceCode, v=3) answers the report, or error 1019 while it is still being
// generated. IBKR allows one request a second and ten a minute per token (error 1018).
//
// The token travels in the URL (t=...). No URL is ever logged or returned, and every error message goes through
// maskToken first, so the token can't reach a log line, provider_events or the browser.

export const FLEX_BASE = 'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService';
export const FLEX_VERSION = '3';
export const IN_PROGRESS = '1019';
/** Waits before each retry of GetStatement while IBKR answers 1019; at most 5 attempts in all. */
export const RETRY_DELAYS_MS = [5_000, 10_000, 20_000, 20_000] as const;
const MIN_GAP_MS = 1_000;
const PER_MINUTE = 10;
const TIMEOUT_MS = 30_000;

export type FlexError =
    | 'expired'       // 1012
    | 'invalidToken'  // 1015
    | 'invalidQuery'  // 1014
    | 'ipRestricted'  // 1013
    | 'rateLimited'   // 1018, or our own limiter
    | 'notReady'      // 1019 after every retry
    | 'unreachable'   // network, timeout, HTTP error
    | 'failed';       // any other IBKR error code

export type FlexResult = { ok: true; xml: string } | { ok: false; error: FlexError; code?: string; message?: string };

/** Replaces the token wherever it appears: a t= query parameter, or the token itself. */
export function maskToken(text: string, token?: string): string {
    let out = String(text ?? '').replace(/([?&]t=)[^&\s"'<>]+/gi, '$1***');
    if (token && token.length >= 4) out = out.split(token).join('***');
    return out;
}

export type FlexDeps = {
    fetch: (url: string, init: { signal: AbortSignal; cache: 'no-store' }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
    sleep: (ms: number) => Promise<void>;
    now: () => number;
};

const defaultDeps: FlexDeps = {
    fetch: (url, init) => fetch(url, init),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
};

// Request times per token (by a short hash, never the token), for the 1/s and 10/min limits
const sent = new Map<string, number[]>();
const tokenKey = (token: string) => `${token.length}:${token.slice(-3)}`;

/** Waits until a request may go out under 1/s and 10/min; false if that would take over a minute. */
async function takeSlot(token: string, deps: FlexDeps): Promise<boolean> {
    const key = tokenKey(token);
    for (let i = 0; i < 3; i++) {
        const now = deps.now();
        const times = (sent.get(key) ?? []).filter((t) => now - t < 60_000);
        const last = times.at(-1);
        let wait = last !== undefined ? Math.max(0, last + MIN_GAP_MS - now) : 0;
        if (times.length >= PER_MINUTE) wait = Math.max(wait, times[0] + 60_000 - now);
        if (wait > 60_000) return false;
        if (wait > 0) { await deps.sleep(wait); continue; }
        times.push(now);
        sent.set(key, times);
        return true;
    }
    return false;
}

const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i'))?.[1]?.trim() ?? '';

const errorOf = (code: string): FlexError =>
    code === '1012' ? 'expired'
        : code === '1015' ? 'invalidToken'
            : code === '1014' ? 'invalidQuery'
                : code === '1013' ? 'ipRestricted'
                    : code === '1018' ? 'rateLimited'
                        : code === IN_PROGRESS ? 'notReady'
                            : 'failed';

type Step = { ok: true; body: string } | { ok: false; error: FlexError; code?: string; message?: string };

async function call(path: 'SendRequest' | 'GetStatement', token: string, q: string, deps: FlexDeps): Promise<Step> {
    if (!(await takeSlot(token, deps))) return { ok: false, error: 'rateLimited' };
    const url = `${FLEX_BASE}/${path}?t=${encodeURIComponent(token)}&q=${encodeURIComponent(q)}&v=${FLEX_VERSION}`;
    try {
        const res = await deps.fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' });
        if (!res.ok) return { ok: false, error: 'unreachable', message: `HTTP ${res.status}` };
        const body = await res.text();
        // An error answer is a FlexStatementResponse whose Status is not Success (Fail, and Warn for 1019 "statement
        // is being generated": 2026-12-17 that Warn was taken for a report and the pull said "not a Flex Query XML").
        // A report is a FlexQueryResponse; SendRequest's own success is a FlexStatementResponse with Status Success.
        if (!/<FlexQueryResponse[\s>]/i.test(body) && /<FlexStatementResponse[\s>]/i.test(body) && !/<Status>\s*Success/i.test(body)) {
            const code = tag(body, 'ErrorCode');
            return { ok: false, error: errorOf(code), code, message: maskToken(tag(body, 'ErrorMessage'), token).slice(0, 200) };
        }
        return { ok: true, body };
    } catch (e) {
        return { ok: false, error: 'unreachable', message: maskToken(e instanceof Error ? e.message : String(e), token).slice(0, 200) };
    }
}

/** SendRequest only: checks the token and Query ID without fetching a report (Profile's "Test connection"). */
export async function sendFlexRequest(token: string, queryId: string, deps: FlexDeps = defaultDeps): Promise<{ ok: true; referenceCode: string } | Exclude<FlexResult, { ok: true }>> {
    const step = await call('SendRequest', token, queryId, deps);
    if (!step.ok) return step;
    const referenceCode = tag(step.body, 'ReferenceCode');
    if (!/<Status>\s*Success/i.test(step.body) || !referenceCode) return { ok: false, error: 'failed', message: 'no reference code' };
    return { ok: true, referenceCode };
}

/** The whole pull: SendRequest, then GetStatement, retrying after 5, 10, 20 and 20 s while IBKR answers 1019. */
export async function fetchFlexStatement(token: string, queryId: string, deps: FlexDeps = defaultDeps): Promise<FlexResult> {
    const sent = await sendFlexRequest(token, queryId, deps);
    if (!sent.ok) return sent;
    for (let attempt = 0; ; attempt++) {
        const step = await call('GetStatement', token, sent.referenceCode, deps);
        if (step.ok) return { ok: true, xml: step.body };
        if (step.code !== IN_PROGRESS || attempt >= RETRY_DELAYS_MS.length) return step;
        await deps.sleep(RETRY_DELAYS_MS[attempt]);
    }
}

// Tests only
export function resetFlexLimiter() {
    sent.clear();
}
