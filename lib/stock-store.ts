import { ledgerVersion, checkLedgerVersion } from '@/lib/ledger/revision';
import { sessionReference } from '@/lib/order-calc';
import { productCents } from '@/lib/ledger/money';
import { visibleEntries } from '@/lib/ledger/visible';
import 'server-only';
import { portfolioByRole, roleAccount } from '@/lib/portfolio';
import { accountCash } from '@/lib/ledger/account-cash';
import { legacyImportFilter, NONE_ID } from '@/lib/portfolio-rules';
import { importState } from '@/lib/order-guard';
import { fundStockOrders, type StockFunding } from '@/lib/stock-funding';
// R26: what the stock order cards, the stock page's "my plan" panel, the review card and the calendar read. Server
// only; every read is for one user.

import { connectToDatabase } from '@/database/mongoose';
import { fillModel, ledgerImportModel } from '@/database/models/ledger.model';
import { decisionModel } from '@/database/models/decision.model';
import { calendarEventModel } from '@/database/models/events-calendar.model';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { basketOf, policyAt, settingsInForce, type PolicyVersion } from '@/lib/policy';
import { readPolicyVersions } from '@/lib/policy-store';
import { readPlanSchedule } from '@/lib/plan-schedule';
import { addDays, nowInNewYork } from '@/lib/nyse-calendar';
import { daysAgo, getDailyBarsResult } from '@/lib/market/daily-bars';
import { lastCompleteIndex, orderAdjustment } from '@/lib/market/reference';
import { gapsFromBars, markupWindowOn, MARKUP_HISTORY_DAYS, NEW_LISTING_SESSIONS, stockMarkup } from '@/lib/order-calc';
import { assessFreshness, type Freshness } from '@/lib/market/freshness';
import { HOLDING_EVENTS, averageCost, investedCost, needsReview, stockStatus, upcomingStockBuys, type HoldingEvent, type PlanFill, type StockPlan, type StockStatus } from '@/lib/stock-plan';

export type ReasonVersion = { version: number; why: string; invalidators: string[]; checklist: string[]; createdAt: string };

export async function readReasons(userId: string, symbol: string): Promise<ReasonVersion[]> {
    const db = await connectToDatabase();
    const rows = await decisionModel(db).find({ userId, symbol }).sort({ version: 1 }).lean();
    return rows.map((r) => ({ version: r.version, why: r.why, invalidators: r.invalidators, checklist: r.checklist, createdAt: new Date(r.createdAt).toISOString() }));
}

/** Every symbol the user has ever planned or written a reason card for: the stock group of the /ledger entry audit. */
export async function readStockSymbols(userId: string): Promise<string[]> {
    const [versions, reasons] = await Promise.all([readPolicyVersions(userId), reasonSymbols(userId)]);
    return [...new Set([...versions.flatMap((v) => (v.settings.stockPlans ?? []).map((p) => p.symbol)), ...reasons])].sort();
}

/** Symbols that have a reason card, for the stock group on /plan. A basket ETF is never on the stock side, even if a
 *  reason card was saved for it (saveReasonCard refuses funds now; older rows may exist): its fills stay in the ETF
 *  audit and it gets no stock order card. */
async function reasonSymbols(userId: string): Promise<string[]> {
    const db = await connectToDatabase();
    const [symbols, versions] = await Promise.all([
        decisionModel(db).distinct('symbol', { userId }) as Promise<string[]>,
        readPolicyVersions(userId),
    ]);
    const basket = new Set(versions.flatMap((v) => basketOf(v.settings)));
    return symbols.filter((s) => !basket.has(s));
}

async function stockFills(userId: string, symbol: string, today: string, accountId?: string): Promise<(PlanFill & { price: number })[]> {
    const db = await connectToDatabase();
    // R60: the stock side's account is the Portfolio with role stock (IBKR before)
    const rows = await fillModel(db).find({ userId, ...await visibleEntries(userId), account: accountId ?? await roleAccount(userId, 'stock'), symbol, effectiveDate: { $lte: today } }, { executionTime: 1, brokerOrderId: 1, effectiveDate: 1, postedDate: 1, action: 1, qty: 1, amountCents: 1, price: 1, reinvestment: 1 }).lean();
    return rows.map((r) => ({ executionTime: r.executionTime, brokerOrderId: r.brokerOrderId, date: r.effectiveDate, postedDate: r.postedDate, action: r.action, qty: r.qty, amountCents: r.amountCents, price: r.price, reinvestment: r.reinvestment }));
}

async function holdingEvents(userId: string, symbol: string, from: string): Promise<HoldingEvent[]> {
    const db = await connectToDatabase();
    const rows = await calendarEventModel(db).find({ userId, symbol, type: { $in: [...HOLDING_EVENTS] }, date: { $gte: from } }, { type: 1, date: 1, quote: 1, url: 1 }).sort({ date: 1 }).lean();
    return rows.map((r) => ({ type: r.type, date: r.date, quote: r.quote, url: r.url }));
}

export type StockReference = { date: string; closeCents: number; markup: number; newListing: boolean; gaps: number; window: number; freshness: Freshness };

async function stockReference(symbol: string, now = new Date(), forOrder = true): Promise<StockReference | null> {
    const daily = await getDailyBarsResult(symbol, daysAgo(MARKUP_HISTORY_DAYS)).catch(() => null);
    if (!daily?.bars.length) return null;
    const i = lastCompleteIndex(daily.bars, now);
    if (i < 0) return null;
    const window = markupWindowOn(nowInNewYork(now).date);
    const action = forOrder ? await orderAdjustment(symbol, daily.bars[i].date, now) : undefined;
    const value = sessionReference(daily.bars[i].close, action?.split, action?.dividend);
    if (!value) return null;
    return {
        date: daily.bars[i].date, closeCents: productCents(1, value), markup: stockMarkup(daily.bars, i, window),
        newListing: i + 1 < NEW_LISTING_SESSIONS, gaps: gapsFromBars(daily.bars, i, window).length, window, freshness: assessFreshness(daily.bars[i].date, now),
    };
}

export type StockCard = {
    symbol: string;
    plan: StockPlan | null;
    pending: { version: number; effectiveAt: string; plan: StockPlan | null }[];
    reason: ReasonVersion | null;
    status: StockStatus;
    funding?: StockFunding;
    reference: StockReference | null;
    upcoming: string[];
};

const planKey = (p: StockPlan | null) => (p ? `${p.lossBudgetCents}:${p.totalBuys}:${p.startWeek}` : '');

/** Versions cooling off that change this stock's plan (from the version before each). A pending change to anything
 *  else, such as the ETF basket, is not listed on the stock's card. */
export function pendingPlanChanges(versions: PolicyVersion[], now: Date, symbol: string) {
    const { current, pending } = policyAt(versions, now);
    const planOf = (v: PolicyVersion | null) => settingsInForce(v).stockPlans.find((p) => p.symbol === symbol) ?? null;
    let prev = planOf(current);
    const out: { version: number; effectiveAt: string; plan: StockPlan | null }[] = [];
    for (const v of pending) {
        const plan = planOf(v);
        if (planKey(plan) !== planKey(prev)) out.push({ version: v.version, effectiveAt: v.effectiveAt, plan });
        prev = plan;
    }
    return out;
}

/** One stock's card: the plan in force (changes cooling off are listed, never used), the latest reason card, this
 *  week's status, the reference close and markup, and the buy dates ahead. */
export async function readStockCard(userId: string, symbol: string, now = new Date(), withReference = true, accountId?: string): Promise<StockCard> {
    const today = nowInNewYork(now).date;
    const [versions, reasons, fills, events, schedule] = await Promise.all([
        readPolicyVersions(userId), readReasons(userId, symbol), stockFills(userId, symbol, today, accountId),
        holdingEvents(userId, symbol, addDays(today, -7)), readPlanSchedule(userId),
    ]);
    const plan = settingsInForce(policyAt(versions, now).current).stockPlans.find((p) => p.symbol === symbol) ?? null;
    const reason = reasons.at(-1) ?? null;
    const status = stockStatus({ plan, hasReason: !!reason, today, fills, events, closed: schedule.closed });
    const invested = investedCost(fills);
    const reference = withReference && (status.kind === 'order' || status.kind === 'eventWeek') ? await stockReference(symbol, now) : null;
    return {
        symbol, plan, pending: pendingPlanChanges(versions, now, symbol), reason, status, reference,
        upcoming: upcomingStockBuys(status, plan, events, schedule.closed, invested),
    };
}

/** Every stock with a plan in force or cooling off, or a reason card: the stock group on /plan. */
export async function readStockCards(userId: string, now = new Date(), withReference = true): Promise<StockCard[]> {
    const versions = await readPolicyVersions(userId);
    const { current, pending } = policyAt(versions, now);
    const symbols = new Set([
        ...settingsInForce(current).stockPlans.map((p) => p.symbol),
        ...pending.flatMap((v) => v.settings.stockPlans.map((p) => p.symbol)),
        ...(await reasonSymbols(userId)),
    ]);
    if (!symbols.size) return [];
    // Resolve the role once so the fills and funding cannot come from different accounts.
    const account = await portfolioByRole(userId, 'stock');
    const db = await connectToDatabase();
    const version = account ? await ledgerVersion(db, userId, account.id).catch(() => null) : null;
    const cards = await Promise.all([...symbols].sort().map((s) => readStockCard(userId, s, now, withReference, account?.id ?? NONE_ID)));
    if (!cards.some(c => c.status.kind === 'order')) return cards;
    if (!account || version === null) return fundStockOrders(cards, null, account?.cashReserveCents ?? 0);
    const today = nowInNewYork(now).date;
    const reserve = account.cashReserveCents ?? 0;
    try {
        const [balance, latest] = await Promise.all([
            accountCash(db, userId, account.id, today),
            account.source === 'manual' ? null : ledgerImportModel(db).findOne({
                userId, ...legacyImportFilter(account.id), source: account.source,
                state: { $nin: ['pending', 'failed', 'recovered'] }, through: { $ne: '' },
            }, { createdAt: 1, through: 1 }).sort({ through: -1, createdAt: -1 }).lean(),
        ]);
        await checkLedgerVersion(db, userId, account.id, version);
        const uploaded = latest ? nowInNewYork(new Date(latest.createdAt)).date : null;
        const last = uploaded && latest?.through && latest.through < uploaded ? latest.through : uploaded;
        const fresh = account.source === 'manual' || importState(last, today).state === 'ok';
        return fundStockOrders(cards, fresh ? balance.cash : null, reserve);
    } catch {
        return fundStockOrders(cards, null, reserve);
    }
}

/** Stock buy dates ahead, per date, for the month calendar. */
export async function readStockBuyDates(userId: string, now = new Date()): Promise<Record<string, string[]>> {
    // The calendar needs dates only: no daily bars (and no Tiingo request) for the reference close
    const cards = await readStockCards(userId, now, false).catch(() => []);
    const out: Record<string, string[]> = {};
    for (const c of cards) for (const d of c.upcoming) (out[d] ??= []).push(c.symbol);
    return out;
}

export type StockReview = { symbol: string; drawdown: number; reason: ReasonVersion | null };

/** Stocks held in IBKR 30% or more under their average cost, not reviewed in the last 30 days (Overview). */
export async function readStockReviews(userId: string, now = new Date()): Promise<StockReview[]> {
    const db = await connectToDatabase();
    const versions = await readPolicyVersions(userId);
    const symbols = settingsInForce(policyAt(versions, now).current).stockPlans.map((p) => p.symbol);
    // One stock at a time cost a round of queries (and possibly a Tiingo fill) each on every Overview load; now they
    // run side by side, and a stock with nothing held asks for no daily bars at all
    const rows = await Promise.all(symbols.map(async (symbol): Promise<StockReview | null> => {
        const fills = await stockFills(userId, symbol, nowInNewYork(now).date);
        if (averageCost(fills) === null) return null;
        const [last, ref] = await Promise.all([
            behaviorEventModel(db).findOne({ userId, type: 'stock_review', 'data.symbol': symbol }, { at: 1 }).sort({ at: -1 }).lean(),
            stockReference(symbol, now, false),
        ]);
        const hit = needsReview({ fills, closeCents: ref?.closeCents ?? null, lastReviewAt: last ? new Date(last.at) : null, now });
        if (!hit) return null;
        return { symbol, drawdown: hit.drawdown, reason: (await readReasons(userId, symbol)).at(-1) ?? null };
    }));
    return rows.filter((r): r is StockReview => r !== null);
}

/** Every reason-card version and review answer, per stock (the review page). */
export async function readStockHistory(userId: string): Promise<{ symbol: string; reasons: ReasonVersion[]; reviews: { at: string; verdict: string; decisionVersion: number | null; drawdown: number | null }[] }[]> {
    const db = await connectToDatabase();
    const [decisions, reviews] = await Promise.all([
        decisionModel(db).find({ userId }).sort({ symbol: 1, version: 1 }).lean(),
        behaviorEventModel(db).find({ userId, type: 'stock_review' }).sort({ at: -1 }).limit(200).lean(),
    ]);
    const symbols = [...new Set([...decisions.map((d) => d.symbol), ...reviews.map((r) => String((r.data as { symbol?: string })?.symbol ?? ''))])].filter(Boolean).sort();
    return symbols.map((symbol) => ({
        symbol,
        reasons: decisions.filter((d) => d.symbol === symbol).map((r) => ({ version: r.version, why: r.why, invalidators: r.invalidators, checklist: r.checklist, createdAt: new Date(r.createdAt).toISOString() })),
        reviews: reviews.filter((r) => (r.data as { symbol?: string })?.symbol === symbol).map((r) => {
            const d = r.data as { verdict?: string; decisionVersion?: number; drawdown?: number };
            return { at: new Date(r.at).toISOString(), verdict: d.verdict ?? '', decisionVersion: d.decisionVersion ?? null, drawdown: d.drawdown ?? null };
        }),
    }));
}
