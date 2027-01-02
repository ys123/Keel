import { visibleEntries } from '@/lib/ledger/visible';
import 'server-only';
import { connectToDatabase } from '@/database/mongoose';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { fillModel } from '@/database/models/ledger.model';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { blocksOf, classifyPlanFill, planBuyDates, summarize, trialStart, type Block, type BlockEvent, type FocusToggle } from '@/lib/behavior';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { readPlanSchedule } from '@/lib/plan-schedule';
import { basketAt } from '@/lib/policy';
import { readPolicyVersions } from '@/lib/policy-store';
import { parseView } from '@/lib/chart/watch-url';
import { sessionMode, watchWeeks, type WatchWeek } from '@/lib/watch';
import { roleAccount } from '@/lib/portfolio';

export type WatchNote = { id: string; at: string; symbol: string; time: string; text: string; view: string | null };
export type BehaviorReview = { blocks: Block[]; summary: ReturnType<typeof summarize>; since: number | null; watch: WatchWeek[]; notes: WatchNote[] };
export const MAX_NOTES_SHOWN = 50;

// A fill's time for the blocks: its trade date at the 16:00 New York close (21:00 UTC, near enough in summer too)
const closeOf = (date: string) => Date.parse(`${date}T21:00:00Z`);

/** Brings off_plan_fill events up to date with the ledger (the review page, and /market's recovery rule, R30). */
export async function syncOffPlanFills(userId: string): Promise<void> {
    const db = await connectToDatabase();
    const Events = behaviorEventModel(db);

    // The plan buys ETFs in the ETF Portfolio (R60; Schwab before); other accounts' trades are never off-plan fills of
    // this plan (R10)
    const fills = await fillModel(db).find({ userId, ...await visibleEntries(userId), account: await roleAccount(userId, 'etf'), effectiveDate: { $lte: nowInNewYork().date }, amountCents: { $ne: 0 } }, { effectiveDate: 1, symbol: 1, qty: 1, reinvestment: 1 }).lean();
    const dates = planBuyDates(nowInNewYork().date, await readPlanSchedule(userId));
    const versions = await readPolicyVersions(userId).catch(() => []);
    // C-14: the order-link credential — planned quantity per fill from the recorded order tickets
    // (order_placed events carry the ticket legs with their linked fill ids and hundredths).
    const placed = await Events.find({ userId, type: 'order_placed' }, { data: 1 }).lean();
    // Per fill, the planned quantity still unclaimed by earlier fills of the same leg, so split fills share
    // the leg's quantity and a same-day excess beyond it classifies off plan instead of hiding in the split.
    const linkedQty = new Map<string, number>();
    const fillById = new Map(fills.map((f) => [String(f._id), f]));
    for (const e of placed) {
        const ticket = (e.data as { ticket?: { legs?: { hundredths?: number | null; fills?: string[] }[] } } | undefined)?.ticket;
        for (const leg of ticket?.legs ?? []) {
            if (typeof leg.hundredths !== 'number') continue;
            let remaining = leg.hundredths / 100;
            const ids = [...(leg.fills ?? [])].sort((a, b) =>
                (fillById.get(a)?.effectiveDate ?? '').localeCompare(fillById.get(b)?.effectiveDate ?? '') || a.localeCompare(b));
            for (const fillId of ids) {
                linkedQty.set(fillId, (linkedQty.get(fillId) ?? 0) + remaining);
                remaining -= fillById.get(fillId)?.qty ?? 0;
            }
        }
    }
    // The basket of the version in force at that day's close
    const classified = fills.map((f) => ({
        fill: f,
        cls: classifyPlanFill(
            { id: String(f._id), date: f.effectiveDate, symbol: f.symbol, qty: f.qty, reinvestment: f.reinvestment, linkedQty: linkedQty.get(String(f._id)) ?? null },
            dates, basketAt(versions, new Date(closeOf(f.effectiveDate))),
        ),
    }));
    // Reclassification is retroactive bookkeeping, not history rewriting: linking a fill later (or a Flex
    // report tagging it DRIP) moves it out of off/unknown, and an unlinked in-window buy leaves "on plan".
    for (const [type, cls] of [['off_plan_fill', 'off'], ['unknown_fill', 'unknown']] as const) {
        const keep = classified.filter((c) => c.cls === cls);
        const stale = classified.filter((c) => c.cls !== cls).map((c) => String(c.fill._id));
        if (stale.length) await Events.deleteMany({ userId, type, ref: { $in: stale } });
        if (keep.length) {
            await Events.bulkWrite(keep.map(({ fill: f }) => ({
                updateOne: {
                    filter: { userId, type, ref: String(f._id) },
                    update: { $setOnInsert: { at: new Date(closeOf(f.effectiveDate)), date: f.effectiveDate, data: { symbol: f.symbol, qty: f.qty } } },
                    upsert: true,
                },
            })), { ordered: false });
        }
    }
}

// Brings off_plan_fill events up to date with the ledger, then builds the four-week blocks for the review page.
export async function getBehaviorReview(): Promise<BehaviorReview> {
    const userId = await requireUserIdForRead();
    await syncOffPlanFills(userId);
    const db = await connectToDatabase();
    const Events = behaviorEventModel(db);
    const versions = await readPolicyVersions(userId).catch(() => []);

    const rows = await Events.find({ userId, type: { $ne: 'watch_session' } }, { type: 1, at: 1, score: 1, data: 1, ref: 1 }).sort({ at: 1 }).lean();
    const toggles: FocusToggle[] = rows
        .filter((r) => r.type === 'rule_change' && (r.data as { setting?: string })?.setting === 'focusMode')
        .map((r) => ({ at: new Date(r.at).getTime(), on: !!(r.data as { value?: boolean }).value }));
    const events: BlockEvent[] = rows
        .filter((r) => r.type === 'page_view' || r.type === 'off_plan_fill' || r.type === 'unknown_fill' || r.type === 'regret_score')
        .map((r) => ({ at: new Date(r.at).getTime(), type: r.type as BlockEvent['type'], score: r.score ?? null }));
    // C-15: the trial starts with the first page view or focus switch only; any other rule change (display
    // timezone, funding day, protocol snapshot) must not move the start. Older fills are history, not the trial.
    const since = trialStart(rows.map((r) => ({
        type: r.type, at: new Date(r.at).getTime(),
        setting: (r.data as { setting?: string } | undefined)?.setting,
    })));
    const blocks = since === null ? [] : blocksOf(events, toggles, since, Date.now());
    // R30: watching per week, beside off-plan fills and policy changes
    const sessions = (await Events.find({ userId, type: 'watch_session', at: { $gte: new Date(Date.now() - 9 * 7 * 24 * 3600_000) } }, { at: 1, data: 1 }).lean())
        .map((r) => ({ at: new Date(r.at).getTime(), seconds: Number((r.data as { seconds?: number })?.seconds) || 0, mode: sessionMode((r.data as { mode?: unknown })?.mode) }));
    const watch = watchWeeks({
        sessions,
        offPlanFills: rows.filter((r) => r.type === 'off_plan_fill').map((r) => new Date(r.at).getTime()),
        policyChanges: versions.map((v) => Date.parse(v.createdAt)),
        now: Date.now(),
    });
    // R70: the notes written on watch charts, newest first
    const notes: WatchNote[] = rows.filter((r) => r.type === 'watch_note').reverse().slice(0, MAX_NOTES_SHOWN).map((r) => {
        const d = (r.data ?? {}) as { symbol?: unknown; time?: unknown; text?: unknown; view?: unknown };
        return { id: String(r.ref ?? ''), at: new Date(r.at).toISOString(), symbol: String(d.symbol ?? ''), time: String(d.time ?? ''), text: String(d.text ?? ''), view: parseView(d.view) };
    });
    return { blocks, summary: summarize(blocks), since, watch, notes };
}
