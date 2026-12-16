// SEC EDGAR client for the event agent (T12/R6). SEC asks every automated client to name a contact in User-Agent and
// to stay under 10 requests a second. The contact email is the user's Profile setting, never a value in the code:
// without it no request is made. Fetching is left to the agent (stage 3); this is the one way it may call SEC.

export const SEC_MAX_PER_SECOND = 10;
const EMAIL = /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/;

export function validSecEmail(email: string): string | null {
    const e = String(email ?? '').trim();
    return e.length <= 200 && EMAIL.test(e) ? e : null;
}

export function secUserAgent(email: string): string | null {
    const e = validSecEmail(email);
    return e ? `Keel (self-hosted) ${e}` : null;
}

// At most SEC_MAX_PER_SECOND starts in any one-second window, shared by every caller in this process
let starts: number[] = [];
export async function secSlot(now: () => number = Date.now, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
    for (;;) {
        const t = now();
        starts = starts.filter((s) => s > t - 1000);
        if (starts.length < SEC_MAX_PER_SECOND) {
            starts.push(t);
            return;
        }
        await sleep(starts[0] + 1000 - t + 1);
    }
}
export function resetSecSlots() {
    starts = [];
}

/** GET a data.sec.gov / www.sec.gov resource. Null without a contact email or on any failure. */
export async function secFetch(url: string, email: string, as: 'json' | 'text' = 'json'): Promise<unknown> {
    const ua = secUserAgent(email);
    const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
    if (!ua || !/^(?:data|www)\.sec\.gov$/.test(host)) return null;
    await secSlot();
    try {
        const res = await fetch(url, { headers: { 'User-Agent': ua, Accept: as === 'json' ? 'application/json' : 'text/html' }, cache: 'no-store', signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return null;
        return as === 'json' ? await res.json() : await res.text();
    } catch {
        return null;
    }
}
