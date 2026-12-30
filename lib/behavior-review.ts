import { visibleEntries } from '@/lib/ledger/visible';
import 'server-only';
import { connectToDatabase } from '@/database/mongoose';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { fillModel } from '@/database/models/ledger.model';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { blocksOf, isOffPlanFill, planBuyDates, summarize, type Block, type BlockEvent, type FocusToggle } from '@/lib/behavior';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { readPlanSchedule } from '@/lib/plan-schedule';
import { basketAt } from '@/lib/policy';
import { readPolicyVersions } from '@/lib/policy-store';
import { parseView } from '@/lib/chart/watch-url';
import { sessionMode, watchWeeks, type WatchWeek } from '@/lib/watch';
import { roleAccount } from '@/lib/portfolio';

export type WatchNote = { id: string; at: string; symbol: string; time: string; text: string; view: string | null };
export type BehaviorReview = {
    exposure?: { hidden: number; visible: number; unknown: number };
    unmatched?: {date:string;symbol:string;qty:number}[];
    blocks: Block[]; summary: ReturnType<typeof summarize>; since: number | null; watch: WatchWeek[]; notes: WatchNote[] };
export const MAX_NOTES_SHOWN = 50;

// A fill's time for the blocks: its trade date at the 16:00 New York close (21:00 UTC, near enough in summer too)
const closeOf = (date: string) => Date.parse(`${date}T21:00:00Z`);

/** Brings off_plan_fill events up to date with the ledger (the review page, and /market's recovery rule, R30). */
export async function syncOffPlanFills(userId: string) {
    const db = await connectToDatabase();
    const Events = behaviorEventModel(db);

    // The plan buys ETFs in the ETF Portfolio (R60; Schwab before); other accounts' trades are never off-plan fills of
    // this plan (R10)
    const account = await roleAccount(userId, 'etf');
    const fills = await fillModel(db).find({ userId, ...await visibleEntries(userId), account, effectiveDate: { $lte: nowInNewYork().date }, amountCents: { $ne: 0 } }, { effectiveDate: 1, symbol: 1, qty: 1, reinvestment: 1 }).lean();
    const dates = planBuyDates(nowInNewYork().date, await readPlanSchedule(userId));
    const versions = await readPolicyVersions(userId).catch(() => []);
    // Correct earlier off-plan flags for fills that a later Flex report has explicitly tagged as DRIP.
    const reinvested = fills.filter(f => f.reinvestment && f.qty > 0).map(f => String(f._id));
    if (reinvested.length) await Events.deleteMany({ userId, type: 'off_plan_fill', ref: { $in: reinvested } });
    // The basket of the version in force at that day's close
    const off = fills.filter((f) => isOffPlanFill({ id: String(f._id), date: f.effectiveDate, symbol: f.symbol, qty: f.qty, reinvestment: f.reinvestment }, dates, basketAt(versions, new Date(closeOf(f.effectiveDate)))));
    if (off.length) {
        await Events.bulkWrite(off.map((f) => ({
            updateOne: {
                filter: { userId, type: 'off_plan_fill', ref: String(f._id) },
                update: { $setOnInsert: { at: new Date(closeOf(f.effectiveDate)), date: f.effectiveDate, data: { symbol: f.symbol, qty: f.qty } } },
                upsert: true,
            },
        })), { ordered: false });
    }
    return { fills, account, off };
}

// Brings off_plan_fill events up to date with the ledger, then builds the four-week blocks for the review page.
export async function getBehaviorReview(): Promise<BehaviorReview> {
    const userId = await requireUserIdForRead();
    const { fills,account,off } = await syncOffPlanFills(userId);
    const db = await connectToDatabase();
    const Events = behaviorEventModel(db);
    const versions = await readPolicyVersions(userId).catch(() => []);

    const rows = await Events.find({ userId, type: { $ne: 'watch_session' } }, { type: 1, at: 1, score: 1, data: 1, ref: 1 }).sort({ at: 1 }).lean();
    const toggles: FocusToggle[] = rows
        .filter((r) => r.type === 'rule_change' && (r.data as { setting?: string })?.setting === 'focusMode')
        .map((r) => ({ at: new Date(r.at).getTime(), on: !!(r.data as { value?: boolean }).value }));
    const events: BlockEvent[] = rows
        .filter((r) => r.type === 'page_view' || r.type === 'off_plan_fill' || r.type === 'regret_score')
        .map((r) => ({ at: new Date(r.at).getTime(), type: r.type as BlockEvent['type'], score: r.score ?? null }));
    // The trial starts with the first page view or focus switch; older off-plan fills are history, not the trial
    const pages = rows.filter(r => r.type === 'page_view');
    const starts = [...pages.map(r => new Date(r.at).getTime()),...toggles.map(t => t.at)];
    const hidden = pages.filter(p=>p.data?.marketHidden === true).length;
    const visible = pages.filter(p=>p.data?.marketHidden === false).length;
    const exposure = {hidden,visible,unknown:pages.length-hidden-visible};
    const linked = new Set(rows.filter(r=>String(r.type) === 'order_receipt' && r.data?.account === account &&
        r.data?.status === 'fill').map(r=>r.data?.fillId));
    const outside = new Set(off.map(f=>String(f._id)));
    const unmatched = fills.filter(f=>f.qty > 0 && !f.reinvestment && !linked.has(String(f._id)) && !outside.has(String(f._id)))
        .map(f=>({date:f.effectiveDate,symbol:f.symbol,qty:f.qty})).sort((a,b)=>b.date.localeCompare(a.date));
    const since = starts.length ? Math.min(...starts) : null;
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
    return { exposure,unmatched,blocks, summary: summarize(blocks), since, watch, notes };
}
