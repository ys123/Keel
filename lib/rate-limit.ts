import { isIP } from "node:net";
import { headers } from "next/headers";
import { connectToDatabase, isWorkersRuntime } from "@/database/mongoose";

type Counter = { _id: string; count: number; expiresAt: Date };
let ttlIndex: Promise<unknown> | null = null;

// Fixed-window counters in MongoDB, shared by every server instance (an in-memory limit resets per serverless
// instance). better-auth's own limiter only runs on its /api/auth routes, not on auth.api calls from server actions.
// Initialize, increment or roll over in one atomic operation, including concurrent first hits.
export async function isRateLimited(key: string, max: number, windowSeconds: number, cost = 1): Promise<boolean> {
    const db = (await connectToDatabase()).connection.db;
    if (!db) throw new Error('Rate limit storage unavailable');
    const counters = db.collection<Counter>('rate_limits');
    ttlIndex ??= counters.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch(() => null);

    const now = new Date();
    const active = { $gt: ['$expiresAt', now] };
    const counter = await counters.findOneAndUpdate(
        { _id: key },
        [{ $set: {
            count: { $cond: [active, { $add: ['$count', cost] }, cost] },
            expiresAt: { $cond: [active, '$expiresAt', new Date(now.getTime() + windowSeconds * 1000)] },
        } }],
        { upsert: true, returnDocument: 'after' },
    );
    return !counter || counter.count > max;
}

// An unproxied self-hosted server cannot distinguish forwarding headers supplied by a
// browser from those added by a proxy. Use shared limits unless the edge overwrites XFF.
export function trustedClientIpHeaders(): string[] {
    if (isWorkersRuntime()) return ['cf-connecting-ip'];
    return process.env.VERCEL === '1' || process.env.KEEL_TRUST_PROXY === 'true' ? ['x-forwarded-for'] : [];
}

export async function clientIp(): Promise<string | null> {
    const [header] = trustedClientIpHeaders();
    if (!header) return null;
    const value = (await headers()).get(header)?.split(',')[0]?.trim();
    return value && isIP(value) ? value : null;
}

// Sign-ups per address per hour. On Vercel one address is one client, so 5. Self-hosted, a whole team can arrive from
// one address (Docker Desktop's port proxy, a proxy that doesn't forward the client), which refused the sixth sign-up
// of the hour (#161); the per-email limit still bounds each account there.
export const signUpLimitPerIp = () => (process.env.VERCEL ? 5 : 30);

/** How many times the per-client budget all clients without a known address share. */
export const NO_IP_BUDGET_FACTOR = 10;

// Self-hosted with nothing in front of Next.js (the shipped docker-compose.yml), no request names its client. Counting
// them all as one client refused the sixth honest sign-up of the hour (#161), so they share a larger instance-wide
// budget instead: it still caps abuse (emails, AI calls) without passing for a per-client limit.
export async function isClientRateLimited(scope: string, max: number, windowSeconds: number): Promise<boolean> {
    const ip = await clientIp();
    if (ip) return isRateLimited(`${scope}:ip:${ip}`, max, windowSeconds);
    return isRateLimited(`${scope}:no-ip`, max * NO_IP_BUDGET_FACTOR, windowSeconds);
}
