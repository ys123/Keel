import { createHash, timingSafeEqual } from 'node:crypto';

// The server-side secret for scheduled calls (R10: the host's crontab; later the agent's /api/agent/run).
// Sent as "x-cron-secret: <secret>" or "Authorization: Bearer <secret>". No secret configured = every call refused.
export const MIN_CRON_SECRET_LENGTH = 16;

const digest = (s: string) => createHash('sha256').update(s).digest();

export function cronAuthorized(headers: { get(name: string): string | null }, secret = process.env.CRON_SECRET?.trim() ?? ''): boolean {
    if (secret.length < MIN_CRON_SECRET_LENGTH) return false;
    const bearer = headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    const given = headers.get('x-cron-secret')?.trim() || bearer || '';
    if (!given) return false;
    return timingSafeEqual(digest(given), digest(secret)); // equal-length digests: no length leak
}
