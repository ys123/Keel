import 'server-only';
import { connectToDatabase } from '@/database/mongoose';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import type { BehaviorReview } from '@/lib/behavior-review';
import { readWithholding } from '@/lib/chart/store';
import { FIRST_CYCLE, nowInNewYork } from '@/lib/nyse-calendar';
import type { AnnualReview } from '@/lib/review/annual';
import { evaluateProtocol, PROTOCOL, PROTOCOL_VERSION, protocolKey, REVIEW_DATE, type ProtocolConstants, type ProtocolQuestion } from '@/lib/review/protocol';
import type { CycleReview, FillQualityView } from '@/lib/review/store';

export type ProtocolVersion = { version: number; at: string; constants: ProtocolConstants; changed: string[] };
export type ProtocolView = { reviewDate: string; version: number; questions: ProtocolQuestion[]; versions: ProtocolVersion[] };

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
    // The first snapshot of a user takes the protocol's own number; later changes count on from the last one
    const own = (constants as { version?: unknown } | null)?.version;
    const version = last ? last.version + 1 : typeof own === 'number' && own >= 1 ? own : 1;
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

    // Questions 1 and 2 are about the plan's weekly buys, in the ETF Portfolio; other accounts' series are not the plan's cycles
    const groups = new Map<string, CycleReview['rows']>();
    for (const row of input.cycles?.rows ?? []) {
        if (!row.onPlan || row.key < FIRST_CYCLE || !row.buys) continue;
        const key = row.account + ':' + row.key;
        const list = groups.get(key) ?? [];
        list.push(row);
        groups.set(key, list);
    }
    const done = [...groups.values()].filter(group => group.every(r => r.status === 'done' && r.markupWindow !== null &&
        r.avgA && r.avgA > 0 && r.avgB && r.avgB > 0 && r.p1 && r.p1 > 0 && r.qty > 0 && r.eligible !== false))
        .map(group => {
            const total = (key: 'avgA' | 'avgB' | 'p1') => group.reduce((sum, r) => sum + r[key]! * r.qty, 0);
            return { avgA: total('avgA'), avgB: total('avgB'), p1: total('p1'),
                offPlan: group.reduce((sum, r) => sum + r.offPlan, 0) };
        });
    const counted = input.quality?.cycles.filter(c => c.key >= FIRST_CYCLE && c.counted > 0 &&
        !input.quality?.rows.some(r => r.plan && r.basis === 'unknown' && input.quality?.cycleOf[r.date] === c.key) &&
        !input.quality?.missed.some(m => input.quality?.cycleOf[m.date] === c.key && m.status === 'unknown')) ?? [];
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
        timingPct: done.map((r) => ((r.avgA! - r.avgB!) / r.avgB!) * 100),
        splitVsLumpPct: done.map((r) => ((r.p1! - r.avgA!) / r.avgA!) * 100),
        series: 1,
        offPlanFills: done.reduce((s, r) => s + r.offPlan, 0),
        regretMean: scores ? scored.reduce((s, b) => s + (b.regretMean ?? 0) * b.regretCount, 0) / scores : null,
        focus: { on: side(summary?.on), off: side(summary?.off) },
        withholding: { actual: gross > 0 ? withheld / gross : null, setting },
        idle: { waitDays: input.cycles?.idleTotals.waitDays ?? null },
        // Only cycles with something counted (a plan buy within its limit, or a settled missed buy) are the sample (BUG-05)
        limitNet: input.quality && counted.length > 0 ? {
            netCents: counted.reduce((s,c) => s + c.netCents, 0), savingsCents: counted.reduce((s,c) => s + c.savingsCents, 0), missedCents: counted.reduce((s,c) => s + c.missedCents, 0),
            pending: counted.reduce((s,c) => s + c.pending, 0), cycles: counted.length,
        } : null,
    });
    return { reviewDate: REVIEW_DATE, version: versions.at(-1)?.version ?? PROTOCOL_VERSION, questions, versions };
}
