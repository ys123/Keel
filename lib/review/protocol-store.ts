import 'server-only';
import { pendingWeeks, unresolvedCost } from './overview';
import { connectToDatabase } from '@/database/mongoose';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import type { BehaviorReview } from '@/lib/behavior-review';
import { readWithholding } from '@/lib/chart/store';
import { nowInNewYork } from '@/lib/nyse-calendar';
import type { AnnualReview } from '@/lib/review/annual';
import { evaluateProtocol, PROTOCOL, PROTOCOL_VERSION, protocolKey, REVIEW_DATE, type ProtocolConstants, type ProtocolQuestion } from '@/lib/review/protocol';
import { cycleBounds, cycleOf, protocolCycleSamples } from '@/lib/review/cycle';
import { addDays, FIRST_CYCLE, shiftMonth } from '@/lib/nyse-calendar';
import { monthEvidenceCents } from '@/lib/order-settings';
import { readOrderSettings } from '@/lib/order-settings-store';
import { readPlanSchedule } from '@/lib/plan-schedule';
import type { CycleReview, FillQualityView } from '@/lib/review/store';

export type ProtocolVersion = { version: number; at: string; constants: ProtocolConstants; changed: string[] };
export type ProtocolView = { reviewDate: string; version: number; questions: ProtocolQuestion[]; versions: ProtocolVersion[];
    /** B-2: denominator bookkeeping for questions 1-2 — zero-buy cycles counted, incomplete cycles named. */
    cycleSamples: { zeroBuyCycles: number; incompleteKeys: string[]; excludedCycles: number }; };

const SETTING = 'reviewProtocol';

/** Top-level constants that differ between two snapshots. */
function changedKeys(a: unknown, b: unknown): string[] {
    const x = (a ?? {}) as Record<string, unknown>;
    const y = (b ?? {}) as Record<string, unknown>;
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => protocolKey(x[k]) !== protocolKey(y[k])).sort();
}

/**
 * Records the protocol in force: a rule_change event with every constant (ref review-protocol:v<n>). The first time
 * writes v1; when the constants differ from the latest snapshot a new version follows. Nothing else ever writes it.
 */
export async function syncProtocolSnapshot(userId: string, constants: unknown = PROTOCOL, now = new Date()): Promise<ProtocolVersion[]> {
    const db = await connectToDatabase();
    const Events = behaviorEventModel(db);
    const read = async () => (await Events.find({ userId, type: 'rule_change', 'data.setting': SETTING }, { at: 1, data: 1 }).sort({ at: 1 }).lean())
        .map((r) => {
            const d = r.data as { version: number; constants: ProtocolConstants };
            return { version: d.version, at: new Date(r.at).toISOString(), constants: d.constants, changed: [] as string[] };
        })
        .filter((v, i, all) => all.findIndex(x => x.version === v.version) === i)
        .sort((a, b) => a.version - b.version)
        .map((v, i, all) => (i === 0 ? v : { ...v, changed: changedKeys(all[i - 1].constants, v.constants) }));
    const versions = await read();
    const last = versions.at(-1);
    if (last && protocolKey(last.constants) === protocolKey(constants)) return versions;
    // L6-08: a snapshot takes the protocol's own version number when it carries one ahead of the last
    // snapshot — a user who skipped v2 must not have v3 constants stored as "version 2". Only a constants
    // change without a version bump (drift) counts on from the last snapshot.
    const own = (constants as { version?: unknown } | null)?.version;
    const ownVersion = typeof own === 'number' && Number.isSafeInteger(own) && own >= 1 ? own : null;
    const version = ownVersion !== null && (!last || ownVersion > last.version) ? ownVersion : (last?.version ?? 0) + 1;
    try {
        await Events.init().catch(() => console.warn('[review] check event indexes for duplicate references'));
        const key = { userId, type: 'rule_change' as const, ref: 'review-protocol:v' + version };
        await Events.updateOne(key, { $setOnInsert: { ...key, at: now, data: { setting: SETTING, version, constants } } }, { upsert: true });
    } catch (e) {
        // Two page loads at once: the unique (userId, type, ref) index lets one of them write
        if ((e as { code?: number }).code !== 11000) throw e;
    }
    return read();
}

/** /performance → "Review protocol" (R49), from the numbers the page has already read. */
export async function getReviewProtocol(input: { cycles: CycleReview | null; annual: AnnualReview | null; behavior: BehaviorReview | null; quality?: FillQualityView | null }): Promise<ProtocolView> {
    const userId = await requireUserIdForRead();
    const [versions, setting] = await Promise.all([syncProtocolSnapshot(userId), readWithholding(userId)]);

    // Questions 1 and 2 are about the plan's weekly buys, in the ETF Portfolio; other accounts' series are not the plan's cycles.
    // C-06/B-2: one sample per funding cycle with symbols combined by dollars, pre-plan cycles excluded,
    // zero-buy cycles kept in the denominator (before the first buy / after buying stops only with plan
    // evidence: a confirmed month amount or a marked order), incomplete cycles named, unverified cycles
    // excluded and never zero-filled.
    const unverified = new Set(pendingWeeks(input.quality ?? null).map(m => input.quality?.cycleOf[m.date]).filter((k): k is string => !!k));
    const [settings, schedule] = await Promise.all([readOrderSettings(userId).catch(() => null), readPlanSchedule(userId).catch(() => null)]);
    const evidenceKeys = new Set<string>();
    // N2: month evidence is the amount in force at the cycle's end (server-stamped monthHistory, the
    // same point-in-time rule as review/store's confirmedCycles) — backfilling a past cycle's amount
    // today must not manufacture its zero-buy denominator, and clearing it today must not revoke one.
    // A legacy amount with no history is grandfathered at its current value (monthEvidenceCents).
    if (settings && schedule) {
        for (const key of new Set([...Object.keys(settings.month), ...Object.keys(settings.monthHistory ?? {})])) {
            const [y, m] = key.split('-').map(Number);
            if (!y || !m) continue;
            const bounds = cycleBounds(y, m, schedule);
            const current = Math.round(Number(settings.month[key] ?? '') * 100);
            if (monthEvidenceCents(settings.monthHistory?.[key], current, addDays(bounds.next, -1)) !== null)
                evidenceKeys.add(key);
        }
    }
    if (schedule) {
        const db = await connectToDatabase();
        const marks = await behaviorEventModel(db).find({ userId, type: 'order_placed' }, { _id: 0, date: 1, ref: 1 }).lean().catch(() => []);
        for (const m of marks) {
            const date = m.date ?? m.ref?.slice(0, 10);
            if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) evidenceKeys.add(cycleOf(date, schedule).key);
        }
    }
    // The last finished cycle: its next cycle has started.
    let throughKey: string | undefined;
    if (schedule) {
        const today = nowInNewYork().date;
        let [y, m] = FIRST_CYCLE.split('-').map(Number);
        for (let guard = 0; guard < 600; guard++) {
            const c = cycleBounds(y, m, schedule);
            if (c.next > today) break;
            throughKey = c.key;
            [y, m] = shiftMonth(y, m, 1);
        }
    }
    const samples = protocolCycleSamples(input.cycles?.rows ?? [], unverified, { evidenceKeys, throughKey });
    const years = input.annual?.years ?? [];
    const gross = years.reduce((s, y) => s + y.distributionsGrossCents, 0);
    const withheld = years.reduce((s, y) => s + y.withheldCents, 0);
    const blocks = input.behavior?.blocks ?? [];
    const scored = blocks.filter((b) => b.regretCount > 0);
    const scores = scored.reduce((s, b) => s + b.regretCount, 0);
    const summary = input.behavior?.summary;
    const side = (s: NonNullable<typeof summary>['on'] | undefined) => ({ blocks: s?.blocks ?? 0, offPlanFills: s?.offPlanFills ?? null, pageViews: s?.pageViews ?? null, regretMean: s?.regretMean ?? null });

    const questions = evaluateProtocol({
        today: nowInNewYork().date,
        timingPct: samples.timingPct,
        splitVsLumpPct: samples.splitVsLumpPct,
        series: 1, // one plan, one new cycle a month, however many symbols it buys (C-06)
        offPlanFills: samples.offPlanFills,
        regretMean: scores ? scored.reduce((s, b) => s + (b.regretMean ?? 0) * b.regretCount, 0) / scores : null,
        focus: { on: side(summary?.on), off: side(summary?.off) },
        withholding: { actual: gross > 0 ? withheld / gross : null, setting },
        idle: { waitDays: input.cycles?.idleTotals.waitDays ?? null },
        // Only cycles with something counted (a plan buy within its limit, or a settled missed buy) are the sample (BUG-05)
        limitNet: input.quality && !unresolvedCost(input.quality) && input.quality.total.counted > 0 ? {
            netCents: input.quality.total.netCents, savingsCents: input.quality.total.savingsCents, missedCents: input.quality.total.missedCents,
            pending: input.quality.total.pending, cycles: input.quality.cycles.filter((c) => c.counted > 0).length,
        } : null,
    });
    return { reviewDate: REVIEW_DATE, version: versions.at(-1)?.version ?? PROTOCOL_VERSION, questions, versions,
        cycleSamples: { zeroBuyCycles: samples.zeroBuyCycles, incompleteKeys: samples.incompleteKeys, excludedCycles: samples.excludedCycles } };
}
