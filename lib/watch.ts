// R30: how much the watch pages are used, and the one rule that offers to put them under focus mode. Pure functions;
// the events come from behavior_events (watch_session, off_plan_fill) and the policy versions.

const DAY_MS = 24 * 3600_000;

// ---- watch_session ----

export const MIN_SESSION_SECONDS = 1;
export const MAX_SESSION_SECONDS = 6 * 3600; // a tab left open over a weekend is not six days of watching
const WATCH_PATH = /^\/(dashboard|market|stocks\/[A-Z0-9.\-]{1,10})$/;

/** Whole seconds from `start` to `end` (ms), capped; null when too short to count. */
export function sessionSeconds(start: number, end: number): number | null {
    const s = Math.round((end - start) / 1000);
    if (!Number.isFinite(s) || s < MIN_SESSION_SECONDS) return null;
    return Math.min(s, MAX_SESSION_SECONDS);
}

/** R68: the watch page's modes, as the beacon names them. A row from before R68 has none: it was the comparison. */
export const SESSION_MODES = ['single', 'compare', 'grid', 'gallery', 'overview'] as const;
export type SessionMode = (typeof SESSION_MODES)[number];
export const sessionMode = (v: unknown): SessionMode => (typeof v === 'string' && (SESSION_MODES as readonly string[]).includes(v) ? (v as SessionMode) : 'compare');

export type WatchSession = { path: string; startedAt: Date; seconds: number; mode: SessionMode; fullscreen: boolean };

/** What the browser sends when a watch page is left or goes to the background; null when it doesn't add up. */
export function parseWatchSession(body: unknown, now: number): WatchSession | null {
    const b = body as { path?: unknown; startedAt?: unknown; seconds?: unknown; mode?: unknown; fullscreen?: unknown } | null;
    if (!b || typeof b.path !== 'string' || !WATCH_PATH.test(b.path)) return null;
    const seconds = typeof b.seconds === 'number' && Number.isInteger(b.seconds) ? b.seconds : NaN;
    if (!(seconds >= MIN_SESSION_SECONDS && seconds <= MAX_SESSION_SECONDS)) return null;
    const startedAt = typeof b.startedAt === 'number' ? b.startedAt : NaN;
    // Started no later than now and no earlier than its own length allows (a minute of clock skew either way)
    if (!Number.isFinite(startedAt) || startedAt > now + 60_000 || startedAt + seconds * 1000 > now + 60_000) return null;
    if (startedAt < now - MAX_SESSION_SECONDS * 1000 - DAY_MS) return null;
    // R68: mode and fullscreen are new; a body without them (an older page still open) is the comparison, not fullscreen
    if ((b.path === '/dashboard') !== (b.mode === 'overview')) return null;
    if (b.mode !== undefined && !(SESSION_MODES as readonly unknown[]).includes(b.mode)) return null;
    return { path: b.path, startedAt: new Date(startedAt), seconds, mode: sessionMode(b.mode), fullscreen: b.fullscreen === true };
}

// ---- the review page ----

export type WatchWeek = {
    start: string; sessions: number; minutes: number; offPlanFills: number; policyChanges: number;
    /** R68: minutes per mode (rounded per mode, so they may not add up to `minutes` exactly). */
    byMode: Record<SessionMode, number>;
};

/** The last `weeks` weeks (Monday to Sunday, UTC dates), newest first: watching beside off-plan fills and policy changes. */
export function watchWeeks(input: { sessions: { at: number; seconds: number; mode?: SessionMode }[]; offPlanFills: number[]; policyChanges: number[]; now: number; weeks?: number }): WatchWeek[] {
    const n = input.weeks ?? 8;
    const today = new Date(input.now);
    const monday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - ((today.getUTCDay() + 6) % 7) * DAY_MS;
    const out: WatchWeek[] = [];
    for (let k = 0; k < n; k++) {
        const from = monday - k * 7 * DAY_MS;
        const to = from + 7 * DAY_MS;
        const inWeek = (t: number) => t >= from && t < to;
        const s = input.sessions.filter((x) => inWeek(x.at));
        out.push({
            start: new Date(from).toISOString().slice(0, 10),
            sessions: s.length,
            minutes: Math.round(s.reduce((sum, x) => sum + x.seconds, 0) / 60),
            offPlanFills: input.offPlanFills.filter(inWeek).length,
            policyChanges: input.policyChanges.filter(inWeek).length,
            byMode: Object.fromEntries(SESSION_MODES.map((m) => [m, Math.round(s.filter((x) => (x.mode ?? 'compare') === m).reduce((sum, x) => sum + x.seconds, 0) / 60)])) as Record<SessionMode, number>,
        });
    }
    return out;
}

// ---- the recovery rule (fixed here, not a setting) ----

export const RECOVERY_BLOCK_DAYS = 28;
export const RECOVERY_AFTER_WATCH_HOURS = 24;

/**
 * When the last four weeks hold an off-plan fill, or a policy change made within 24 hours after a watch session
 * ended, the time of the latest such act; null otherwise. The /market page asks once per trigger whether focus mode
 * should hide the watch pages too.
 */
export function recoveryTrigger(input: { sessions: { at: number; seconds: number }[]; offPlanFills: number[]; policyChanges: number[]; now: number }): number | null {
    const since = input.now - RECOVERY_BLOCK_DAYS * DAY_MS;
    let latest: number | null = null;
    const take = (t: number) => { if (latest === null || t > latest) latest = t; };
    for (const t of input.offPlanFills) if (t >= since && t <= input.now) take(t);
    const ends = input.sessions.map((s) => s.at + s.seconds * 1000);
    for (const t of input.policyChanges) {
        if (t < since || t > input.now) continue;
        if (ends.some((e) => e <= t && t - e <= RECOVERY_AFTER_WATCH_HOURS * 3600_000) || input.sessions.some((s) => s.at <= t && t <= s.at + s.seconds * 1000)) take(t);
    }
    return latest;
}

/** Ask once per trigger, and never once the user has already put the watch pages under focus mode. */
export const shouldAskRecovery = (trigger: number | null, askedAt: number | null, hidesMarket: boolean) =>
    trigger !== null && !hidesMarket && (askedAt === null || askedAt < trigger);
