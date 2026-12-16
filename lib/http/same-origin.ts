// Is a browser request from this app's own page? Used by /api/background (and any other JSON endpoint that is not a
// server action) to refuse cross-site calls.
//
// Not `req.nextUrl.origin`: in the standalone server (Docker) that is built from the address the server listens on
// (HOSTNAME=0.0.0.0, or localhost), not from the address the browser used, so a page opened at
// http://192.168.100.1:3000 never matched it and every call was refused (test report BUG-01). The browser's own
// Host header (or X-Forwarded-Host behind a proxy) is what its Origin must match; BETTER_AUTH_URL and
// ALLOWED_ORIGINS (comma-separated) are accepted as well, for setups where a proxy rewrites Host.

export type OriginHeaders = { get(name: string): string | null };

function hostOf(origin: string): string | null {
    try {
        return new URL(origin).host.toLowerCase();
    } catch {
        return null;
    }
}

function first(v: string | null): string | null {
    const s = v?.split(',')[0]?.trim();
    return s ? s.toLowerCase() : null;
}

export function configuredOrigins(env: Record<string, string | undefined> = process.env): string[] {
    return [env.BETTER_AUTH_URL, ...(env.ALLOWED_ORIGINS ?? '').split(',')]
        .map((s) => s?.trim())
        .filter((s): s is string => !!s)
        .map((s) => { try { return new URL(s).origin.toLowerCase(); } catch { return ''; } })
        .filter(Boolean);
}

/** true when the request carries no Origin (same-origin GET-like fetches in some browsers, server-to-server) or an
 *  Origin whose host is the Host the browser sent, or one of the configured origins. */
export function isSameOrigin(headers: OriginHeaders, env: Record<string, string | undefined> = process.env): boolean {
    const origin = headers.get('origin');
    if (!origin) return true;
    if (origin === 'null') return false;
    const host = hostOf(origin);
    if (!host) return false;
    const requestHosts = [first(headers.get('x-forwarded-host')), first(headers.get('host'))].filter(Boolean);
    if (requestHosts.includes(host)) return true;
    return configuredOrigins(env).includes(origin.toLowerCase());
}
