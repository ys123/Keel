'use server';

import { eligibleFill, legBalance, ticketHold, ticketStatus, validateTicket, type Execution, type OrderLeg, type Ticket, type Disposition } from '@/lib/order-ticket';
import { LedgerChanged, ledgerVersion, checkLedgerVersion, ledgerWrite } from '@/lib/ledger/revision';
import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { cashFlowModel, fillModel, ledgerImportModel } from '@/database/models/ledger.model';
import { importState, type ImportState } from '@/lib/order-guard';
import { orderSettingsModel } from '@/database/models/order-settings.model';
import { requireUserId, requireUserIdForRead } from '@/lib/better-auth/auth';
import { readPlanSchedule } from '@/lib/plan-schedule';
import { readOrderSettings } from '@/lib/order-settings-store';
import { readBoundaryChoices } from '@/lib/boundary-store';
import { boundaryOf, isMerged, orderCycle, type BoundaryChoices } from '@/lib/boundary';
import { accountCash } from '@/lib/ledger/account-cash';
import { rolloverMode, validReserve, type OpeningCash, type RolloverMode } from '@/lib/ledger/rollover';
import { dividendCredit, orderBudget, type BudgetActivity } from '@/lib/order-budget';
import { getReference } from '@/lib/market/reference';
import { capOf, DEFAULT_MARKUP } from '@/lib/order-calc';
import { dividendCashCredit, reinvestmentMode, SCHWAB_REINVEST_DIVIDEND, SCHWAB_REINVEST_SHARES, type ReinvestmentMode } from '@/lib/ledger/reinvestment';
import { parseCents } from '@/lib/ledger/money';
import { buyWeekEnd } from '@/lib/calendar/month';
import { cycleOfDate, cycleStart, nowInNewYork, shiftMonth, type FundingSchedule } from '@/lib/nyse-calendar';
import { nextMonthHistory, prefillAmount, sanitizeMonthHistory, sanitizeOrderSettings, SYMBOL_RE, weekBuyDate, type OrderSettings, type Prefill } from '@/lib/order-settings';
import { portfolioByRole } from '@/lib/portfolio';
import { legacyImportFilter, MIGRATED_ETF_ID, type PortfolioSource } from '@/lib/portfolio-rules';

export async function getOrderSettings(): Promise<OrderSettings | null> {
    const userId = await requireUserIdForRead();
    const db = await connectToDatabase();
    const row = await orderSettingsModel(db).findOne({ userId }, { settings: 1, revision: 1 }).lean();
    return row ? { ...sanitizeOrderSettings(row.settings), revision: row.revision ?? 0 } : null;
}

export async function saveOrderSettings(raw: unknown): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    const settings = sanitizeOrderSettings(raw);
    const db = await connectToDatabase();
    // R66: the order card saves only what it records (amounts, cash typed, closes typed, the symbol picked). Extra
    // closed days are a setting, changed in Profile (saveMarketClosures): a card open in another tab must not write
    // its old copy back. They are written here only once, at creation.
    // plan / mode are retired: the investment policy (or DEFAULT_POLICY) decides the order type and shares.
    const { month, over, sym, manual, recent, closed } = settings;
    const revision = (raw as OrderSettings | null)?.revision ?? 0;
    if (!Number.isSafeInteger(revision) || revision < 0) return { ok: false };
    // L6-S1: stamp month-amount changes server-side against the stored copy. The revision
    // compare-and-set below is what makes this read safe: a concurrent save bumps the revision
    // and this update then matches nothing, history included.
    const stored = await orderSettingsModel(db).findOne({ userId }, { settings: 1 }).lean();
    const monthHistory = nextMonthHistory(
        sanitizeMonthHistory((stored?.settings as OrderSettings | undefined)?.monthHistory),
        sanitizeOrderSettings(stored?.settings).month, month, nowInNewYork().date);
    try {
        const result = await orderSettingsModel(db).updateOne(
            { userId, ...(revision ? { revision } : { $or: [{ revision: 0 }, { revision: { $exists: false } }] }) },
            { $inc: { revision: 1 }, $set: { 'settings.month': month, 'settings.monthHistory': monthHistory, 'settings.over': over, 'settings.sym': sym, 'settings.manual': manual, 'settings.manualDate': settings.manualDate ?? '', 'settings.recent': recent }, $setOnInsert: { 'settings.closed': closed } },
            { upsert: revision === 0 },
        );
        return { ok: !!(result.matchedCount || result.upsertedCount) };
    } catch (error) {
        if ((error as { code?: number }).code === 11000) return { ok: false };
        throw error;
    }
}

export type OrderGuide = {
    cycleKey: string | null;
    prefill: Prefill;
    buyDate: string | null;   // this week's buy
    placed: boolean;          // step 2: this week's own order is placed (mark, or its fill)
    filled: boolean;          // step 3: this week's own fill is in the ledger
    /** C-04: an earlier order (old GTC leg) filled this week. Not this week's
     * plan done, but the week is spent: no new order until next week. */
    priorOrderFilled?: boolean;
    /** Any buy of the card's symbol landed this week, whoever's order it was. */
    weekBuy?: boolean;
    // R39: what the card's two guards need
    account?: string;
    source?: PortfolioSource;
    lastImportAt?: string | null;
    lastImport: string | null; // the last Schwab CSV import, New York date
    importState: ImportState;
    cashCents: number | null; // the ETF Portfolio's cash in the ledger; null with nothing in it
    /** R60: the user has no ETF Portfolio: the card says to set one up in Profile → Portfolio */
    noPortfolio?: boolean;
    activity?: BudgetActivity;
    tickets?: Ticket[];
    executions?: Execution[];
    reservations?: Record<string, number>;
    /** Posted-but-unlinked candidate amounts per buy day, capped at the hold (L3-6). */
    unlinkedCents?: Record<string, number>;
    /** Cash is unknown only for want of manual evidence: no reconciled statement, or a stale one (B-10). */
    cashEvidence?: 'manual' | 'manual_stale';
    version?: number;
    reinvestmentMode?: ReinvestmentMode;
    reinvestmentModeMismatch?: boolean;
    rolloverMode?: RolloverMode;
    cashReserveCents?: number;
    opening?: OpeningCash;
    reinvestmentConflict?: boolean;
    reconciliationConflict?: boolean;
    /** C-02: qty × price contradicts the net amount after the last statement. */
    contradictoryFill?: boolean;
    next?: string;
    failed?: boolean;
};

// Monday's last buy and Tuesday's new d1 can share a week. Split orders switch
// on d1 itself. A merge switches earlier, before the old last buy.
function guideWindow(today: string, closed: ReadonlySet<string>, funding: FundingSchedule, choices: BoundaryChoices) {
    const week = weekBuyDate(today, closed, funding);
    if (!week) return { buyDate: null, end: null };
    const boundary = boundaryOf(week, closed, funding);
    if (boundary?.last === week) {
        if (isMerged(boundary, choices) || today >= boundary.d1) {
            return { buyDate: boundary.d1, end: buyWeekEnd(boundary.d1) };
        }
        return { buyDate: week, end: boundary.d1 };
    }
    return { buyDate: week, end: buyWeekEnd(week) };
}

/** The three steps on /plan (R12) and the amount suggestion for a cycle with none yet. */
export async function getOrderGuide(symbol: string): Promise<OrderGuide> {
    const empty: OrderGuide = { cycleKey: null, prefill: null, buyDate: null, placed: false, filled: false, lastImport: null, importState: { state: 'never', days: null }, cashCents: null };
    try {
        const userId = await requireUserIdForRead();
        const sym = SYMBOL_RE.test(String(symbol)) ? String(symbol) : 'QQQI';
        const db = await connectToDatabase();
        // R60: the ETF plan's account is the Portfolio with role etf (Schwab before)
        const [settings, etf] = await Promise.all([readOrderSettings(userId), portfolioByRole(userId, 'etf')]);
        if (!etf) return { ...empty, noPortfolio: true };
        const account = etf.id;
        // Include prefill, marks, fills and dividends in the same read as cash.
        const version = await ledgerVersion(db, userId, account);
        const [{ funding, closed }, choices] = await Promise.all([readPlanSchedule(userId, settings), readBoundaryChoices(userId)]);
        const today = nowInNewYork().date;
        // A merged boundary week (R17): the card's cycle and this week's order move to d1
        const cyc = orderCycle(today, closed, funding, choices);
        const { buyDate, end } = guideWindow(today, closed, funding, choices);
        let prefill: Prefill = null;
        if (cyc && !(Number(settings.month[cyc.key]) > 0)) {
            // Use the later date, as for opening cash. Never suggest a deposit
            // in two cycles just because a buy schedule crosses month-end.
            const start = cyc.key + '-01';
            const deposits = await cashFlowModel(db).find({
                userId, account, type: 'deposit', amountCents: { $gt: 0 }, effectiveDate: { $lte: today },
                $or: [{ effectiveDate: { $gte: start } }, { postedDate: { $gte: start } }],
            }, { effectiveDate: 1, postedDate: 1, amountCents: 1 }).lean();
            prefill = prefillAmount(cyc, settings.month, deposits.map(d => ({
                date: d.postedDate > d.effectiveDate ? d.postedDate : d.effectiveDate, amountCents: d.amountCents,
            })).filter(d => d.date <= today));
        }
        // Include the preceding cycle for an explicitly merged boundary week. Keep only
        // buy debits and placement facts for this user's ETF account, never another role.
        const from = cyc ? cycleStart(...shiftMonth(cyc.year, cyc.month, -1), closed, funding) : today;
        const mode = rolloverMode(etf.rolloverMode);
        const cashReserveCents = mode === 'off' ? 0 : etf.cashReserveCents ?? 0;
        if (!validReserve(cashReserveCents)) return { ...empty, failed: true };
        const source = etf.source;
        const needsImport = source !== 'manual';
        const [lastImportRow, balance, debits, marks, credits, conflict] = await Promise.all([
            needsImport ? ledgerImportModel(db).findOne({ userId, ...legacyImportFilter(account), source, state: { $nin: ['pending', 'failed', 'recovered'] }, through: { $ne: '' } }, { createdAt: 1, through: 1 }).sort({ through: -1, createdAt: -1 }).lean() : Promise.resolve(null),
            accountCash(db, userId, account, today, (mode !== 'off' || etf.reinvestmentMode === 'drip') && cyc ? { start: cyc.dates[0], month: cyc.key + '-01' } : undefined),
            // A DRIP debit effective before the window but posted inside it
            // still pairs with its dividend credit (C-01), so posted counts too.
            // S6: each branch is bounded on its own date field (effective /
            // posted, both indexed); a DRIP effective before the window but
            // posted inside it still pairs with its dividend (C-01).
            fillModel(db).find({ userId, account, qty: { $gt: 0 }, amountCents: { $lt: 0 },
                $or: [{ effectiveDate: { $gte: from, $lte: today } },
                    { postedDate: { $gte: from, $lte: today }, effectiveDate: { $lte: today } }] },
                { effectiveDate: 1, postedDate: 1, symbol: 1, amountCents: 1, reinvestment: 1 }).lean(),
            behaviorEventModel(db).find({ userId, type: 'order_placed', $or: [
                { ref: { $gte: from, $lt: (cyc?.next ?? today) + '~' } }, { 'data.account': account, 'data.ticket': { $exists: true } },
            ] },
                { ref: 1, data: 1, _id: 0 }).lean(),
            etf.reinvestmentMode === 'dca' || etf.reinvestmentMode === 'drip' ? readDividendCredits(db, userId, account, from, today, etf.reinvestmentMode) : Promise.resolve([]),
            cashFlowModel(db).exists({ userId, account, $or: [{ action: SCHWAB_REINVEST_SHARES }, { action: SCHWAB_REINVEST_DIVIDEND, type: { $ne: 'distribution' } }] }),
        ]);
        await checkLedgerVersion(db, userId, account, version);
        const { cash, opening } = balance;
        if ((cash !== null && !Number.isSafeInteger(cash)) || debits.some(f => !Number.isSafeInteger(f.amountCents)) || credits.some(c => !Number.isSafeInteger(c.amount))) {
            return { ...empty, failed: true };
        }
        const tickets: Ticket[] = marks.flatMap(m => {
            if (m.data?.account !== account || !m.ref || !Array.isArray(m.data.ticket)) return [];
            const budget = m.data.budgetCents;
            const attested = m.data.actionAttested as { source?: unknown } | undefined;
            return [{ date: m.ref.slice(0, 10), symbol: String(m.data.symbol), legs: m.data.ticket,
                ...(typeof budget === 'number' && Number.isSafeInteger(budget) && budget > 0 && { budgetCents: budget }),
                ...(typeof attested?.source === 'string' && attested.source && { actionAttested: { source: attested.source } }) }];
        });
        const executions: Execution[] = tickets.length ? (await fillModel(db).find({ userId, account, qty: { $gt: 0 },
            amountCents: { $lt: 0 }, reinvestment: { $ne: true }, effectiveDate: { $gte: tickets.reduce((d, t) => d < t.date ? d : t.date, today), $lte: today },
            symbol: { $in: [...new Set(tickets.map(t => t.symbol))] },
        }, { effectiveDate: 1, qty: 1, symbol: 1, price: 1, amountCents: 1, brokerOrderId: 1 }).lean()).map(f => ({
            id: String(f._id), date: f.effectiveDate, symbol: f.symbol, price: f.price, qty: f.qty, spent: -f.amountCents,
            // C-20: carry the broker's own order number to the check list.
            ...(f.brokerOrderId ? { brokerOrderId: f.brokerOrderId } : {}),
        })) : [];
        if (tickets.length) await checkLedgerVersion(db, userId, account, version);
        const reservations = Object.fromEntries(tickets.map(t => [t.date, ticketHold(t, executions)]));
        const claimed = new Set(tickets.flatMap(t => t.legs.flatMap(l => l.fills)));
        const unlinkedCents = Object.fromEntries(tickets.map(t => {
            const status = ticketStatus(t, executions, claimed);
            return [t.date, Math.min(status.held, status.candidateCents)];
        }).filter(([, n]) => (n as number) > 0));
        // L2-F6: a statement conflict pauses ordering, but the ticket card and its link entry must stay:
        // the fill that caused the mismatch is exactly the one waiting to be linked. Cash stays null and
        // failed stays true, so copy/mark remain blocked; only bookkeeping (reconcileOrderLeg) may proceed.
        if (conflict || balance.unreconciled) return { ...empty, account, source: etf.source, failed: true, version,
            buyDate, next: cyc?.next, placed: tickets.some((t) => t.date === buyDate), tickets, executions, reservations, unlinkedCents,
            ...(conflict ? { reinvestmentConflict: true } : { reconciliationConflict: true, contradictoryFill: balance.contradictoryFill }) };
        const linkedDate = new Map(tickets.flatMap(t => t.legs.flatMap(l => l.fills.map(id => [id, t.date] as const))));
        const activity: BudgetActivity = {
            from, asOf: today,
            buys: debits.filter(f => !f.reinvestment && f.effectiveDate >= from).map(f => ({ date: f.effectiveDate, symbol: f.symbol, spent: -f.amountCents,
                ...(linkedDate.has(String(f._id)) && { linkedDate: linkedDate.get(String(f._id)) }) })),
            // Same attribution as dividend credits (later of posted/effective),
            // so one DRIP event is never split across a cycle boundary (C-01).
            reinvestments: debits.filter(f => f.reinvestment).map(f => ({
                date: (f.postedDate ?? f.effectiveDate) > f.effectiveDate ? f.postedDate! : f.effectiveDate, spent: -f.amountCents,
            })),
            dividendCredits: credits,
            placed: marks.filter(m => (m.data?.account ?? MIGRATED_ETF_ID) === account).map(m => ({
                date: m.ref!.slice(0, 10), symbol: String(m.data?.symbol ?? ''), ladder: m.data?.ladder === true,
                carry: typeof m.data?.carry === 'number' && m.data.carry > 0 ? m.data.carry : 0,
            })),
        };
        // C-04: an old GTC leg filling this week is not this week's plan
        // placed or filled. Attribute a week buy to an earlier ticket when
        // the user linked it there, or (with no mark this week) when it is
        // eligible for that ticket's still-open GTC leg. The week is spent
        // either way: markOrderPlaced and the budget keep blocking a second
        // order, they just no longer claim a new order was completed.
        const weekBuys = buyDate && end ? debits.filter(f => !f.reinvestment && f.symbol === sym &&
            f.effectiveDate >= buyDate && f.effectiveDate < end) : [];
        const markThisWeek = activity.placed.some(m => m.date === buyDate);
        const priorTickets = buyDate ? tickets.filter(t => t.date < buyDate) : [];
        const priorIds = new Set<string>();
        for (const t of priorTickets) for (const leg of t.legs) for (const id of leg.fills) priorIds.add(id);
        // S5: attribution runs even when this week is marked — an unlinked
        // fill eligible for an earlier open GTC leg is that leg's fill, not
        // proof this week's order filled, unless it is linked to (or only
        // eligible for) this week's own ticket.
        const currentTicket = buyDate ? tickets.find(t => t.date === buyDate) : undefined;
        const currentIds = new Set(currentTicket?.legs.flatMap(l => l.fills) ?? []);
        for (const e of executions) {
            if (e.symbol !== sym || !buyDate || !end || e.date < buyDate || e.date >= end || currentIds.has(e.id)) continue;
            if (!priorTickets.some(t => t.legs.some(leg => leg.state === 'open' && eligibleFill(t, leg, e)))) continue;
            if (currentTicket?.legs.some(leg => leg.state === 'open' && eligibleFill(currentTicket, leg, e))) continue;
            priorIds.add(e.id);
        }
        const weekBuy = weekBuys.length > 0;
        const priorOrderFilled = weekBuys.some(f => priorIds.has(String(f._id)));
        const filled = weekBuys.some(f => !priorIds.has(String(f._id)));
        const placed = markThisWeek || filled;
        const uploaded = lastImportRow ? nowInNewYork(new Date(lastImportRow.createdAt)).date : null;
        const lastImport = uploaded && lastImportRow?.through && lastImportRow.through < uploaded ? lastImportRow.through : uploaded;
        const imports = needsImport ? importState(lastImport, today) : { state: 'ok' as const, days: null };
        return { account, version, tickets, executions, reservations, unlinkedCents, ...(balance.cashEvidence && { cashEvidence: balance.cashEvidence }), source: etf.source, rolloverMode: mode, cashReserveCents, opening, lastImportAt: lastImportRow ? new Date(lastImportRow.createdAt).toISOString() : null, cycleKey: cyc?.key ?? null, prefill, buyDate, placed, filled, priorOrderFilled, weekBuy, lastImport, importState: imports, cashCents: cash, noPortfolio: false, reinvestmentMode: reinvestmentMode(etf.reinvestmentMode),
            reinvestmentModeMismatch: etf.reinvestmentMode !== 'drip' && debits.some(f => f.reinvestment), activity, next: cyc?.next };
    } catch {
        return { ...empty, failed: true };
    }
}

/** Step 2: "I've placed this week's order" (logged once per buy date in behavior_events). */
export async function markOrderPlaced(buyDate: string, symbol: string, details?: { carry: number; ladder: boolean; ticket?: OrderLeg[]; version?: number; account?: string; budgetCents?: number; actionAttested?: { source: string } }): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    const date = buyDate;
    const carry = details?.carry ?? 0;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        typeof symbol !== 'string' || !SYMBOL_RE.test(symbol) ||
        !Number.isSafeInteger(carry) || carry < 0 ||
        (details?.budgetCents !== undefined && (!Number.isSafeInteger(details.budgetCents) || details.budgetCents < 1)) ||
        // A ticket mark freezes the budget it was sized from; without one
        // there is nothing for the server to check the ticket against (B-7).
        (details?.ticket !== undefined && details.budgetCents === undefined) ||
        (details?.ticket === undefined && (details?.budgetCents !== undefined || details?.actionAttested !== undefined)) ||
        (details?.actionAttested !== undefined && (typeof details.actionAttested?.source !== 'string' ||
            !details.actionAttested.source.trim() || details.actionAttested.source.trim().length > 100)) ||
        (details !== undefined && typeof details?.ladder !== 'boolean')) return { ok: false };
    const [settings, etf, choices] = await Promise.all([
        readOrderSettings(userId), portfolioByRole(userId, 'etf'), readBoundaryChoices(userId),
    ]);
    const { funding, closed } = await readPlanSchedule(userId, settings);
    if (!etf || !cycleOfDate(date, closed, funding)) return { ok: false };
    const today = nowInNewYork().date;
    if (date !== guideWindow(today, closed, funding, choices).buyDate) return { ok: false };
    // B-8: recording an earlier placement (no ticket) is booking a past
    // fact and stays allowed after the buy day. Marking on or before the
    // buy day itself must carry a ticket, so the cash and corporate-action
    // gates below cannot be bypassed by omitting it.
    if (details?.ticket === undefined && date >= today) return { ok: false };
    const db = await connectToDatabase();
    const version = await ledgerVersion(db, userId, etf.id).catch(() => null);
    if (version === null || (details?.account !== undefined && details.account !== etf.id) ||
        (details?.version !== undefined && version !== details.version)) return { ok: false };
    const guide = await getOrderGuide(symbol);
    // C-04防重: an old order filling this week spends the week even though
    // it is not this week's plan; never record a second order on top of it.
    if (guide.failed || guide.account !== etf.id || guide.priorOrderFilled || (details?.version !== undefined && guide.filled)) return { ok: false };
    const ticket = details?.ticket === undefined ? undefined : validateTicket(details.ticket, details.ladder);
    if (ticket === null) return { ok: false };
    if (ticket) {
        const reserved = ticket.reduce((s, leg) => s + leg.reserved, 0);
        const already = Object.values(guide.reservations ?? {}).reduce((a, b) => a + b, 0);
        // G6 B4 (tightening): unknown cash cannot be marked — a typed monthly amount is not cash evidence.
        // Recording an earlier placement without a ticket stays allowed: that is booking a past fact.
        if (details?.account !== etf.id || details.version !== version || guide.placed || guide.next !== date ||
            guide.importState.state === 'stale' || carry > reserved || guide.cashCents == null ||
            reserved + already + (guide.cashReserveCents ?? 0) > guide.cashCents) return { ok: false };
        // B-7: the frozen budget is checked against a server recomputation
        // (verified=true gives the largest releasable amount, so a budget
        // the card could legitimately show always fits), never taken on
        // trust; it also cannot be smaller than the ticket it sized.
        const cycle = orderCycle(today, closed, funding, choices);
        // B-7: today's corporate action is rechecked on the server against
        // the same reference the card shows. Feed-verified needs nothing;
        // unknown (or no feed at all, e.g. a typed price) needs a manual
        // attestation with a named source, recorded with the ticket.
        const reference = await getReference(symbol).catch(() => null);
        const manualPrice = settings.manualDate && settings.manualDate !== date ? null : parseCents(settings.manual[symbol]);
        const price = manualPrice || (reference && !reference.freshness.stale ? reference.closeCents : 0);
        const recomputed = cycle?.next === date ? orderBudget({
            cycle, monthly: key => parseCents(settings.month[key]) ?? 0,
            override: d => settings.over[d] ? parseCents(settings.over[d]) ?? 0 : null,
            cap: price ? capOf(price, reference?.markup ?? DEFAULT_MARKUP) : Math.max(...ticket.map(leg => leg.limit)),
            closed, funding, choices, ledger: guide, ladder: details.ladder, verified: true,
        }).amount : 0;
        if (details.budgetCents! < reserved || details.budgetCents! > Math.max(recomputed, reserved)) return { ok: false };
        const actionVerified = !!reference && !reference.adjustmentUnknown;
        if (!actionVerified && !details.actionAttested?.source.trim()) return { ok: false };
    }
    if (carry > 0) {
        // A client cannot arbitrarily increase the new cycle's budget with a carry credit.
        const boundary = boundaryOf(date, closed, funding);
        if (boundary?.d1 !== date || !isMerged(boundary, choices)) return { ok: false };
        const prev = boundary.lastCycle;
        const principal = parseCents(settings.month[prev.key]) ?? 0;
        const [rows, credits] = await Promise.all([
            fillModel(db).find({ userId, account: etf.id, qty: { $gt: 0 }, amountCents: { $lt: 0 }, effectiveDate: { $gte: prev.dates[0], $lt: date, $lte: today } }, { effectiveDate: 1, amountCents: 1, reinvestment: 1 }).lean(),
            etf.reinvestmentMode === 'dca' ? readDividendCredits(db, userId, etf.id, prev.dates[0], today, 'dca') : Promise.resolve([]),
        ]);
        const spent = rows.filter(f => !f.reinvestment).reduce((s, f) => s - f.amountCents, 0);
        const credit = etf.reinvestmentMode === 'dca' && guide.importState.state === 'ok' && guide.cashCents !== null ? dividendCredit({ asOf: today, from: prev.dates[0], buys: [], placed: [], dividendCredits: credits,
            reinvestments: rows.filter(f => f.reinvestment).map(f => ({ date: f.effectiveDate, spent: -f.amountCents })) }, prev.dates[0], boundary.last) : 0;
        if (!Number.isSafeInteger(spent) || !Number.isSafeInteger(credit) || carry > principal + credit - spent) return { ok: false };
    }
    // Legacy rows use the bare date. Keep them readable without mutating
    // an old owner's mark after the ETF role moves to another portfolio.
    // N4: an existing mark for the day only repeats idempotently when it is
    // the same order (symbol, carry, ladder, ticket). A second tab marking
    // a different symbol must hear ok:false, not a silent ok that drops it.
    const existingMark = guide.activity?.placed.find(p => p.date === date);
    if (existingMark) {
        const existingTicket = guide.tickets?.find(t => t.date === date);
        const sameTicket = ticket === undefined ? existingTicket === undefined
            : existingTicket !== undefined && JSON.stringify(existingTicket.legs) === JSON.stringify(ticket);
        const same = (!existingMark.symbol || existingMark.symbol === symbol) &&
            existingMark.carry === carry && existingMark.ladder === (details?.ladder === true) && sameTicket;
        return { ok: same };
    }
    const marked = await ledgerWrite(db, userId, etf.id, async () => behaviorEventModel(db).updateOne(
        { userId, type: 'order_placed', ref: date + ':' + etf.id },
        { $setOnInsert: { at: new Date(), date, data: { account: etf.id, carry, ladder: details?.ladder === true, symbol, ...(ticket && { ticket }),
            ...(ticket && details?.budgetCents && { budgetCents: details.budgetCents }),
            ...(ticket && details?.actionAttested && { actionAttested: { source: details.actionAttested.source.trim() } }) } } },
        { upsert: true },
    ), version).catch(error => {
        if (error instanceof LedgerChanged) return null;
        throw error;
    });
    if (!marked) return { ok: false };
    if (!marked.upsertedCount) {
        // The row already existed but the guide could not see it (another
        // portfolio's mark under this ref): only the same order may pass.
        const row = await behaviorEventModel(db).findOne({ userId, type: 'order_placed', ref: date + ':' + etf.id }, { data: 1 }).lean();
        const data = row?.data as { account?: string; symbol?: string } | undefined;
        if (!row || data?.account !== etf.id || (data.symbol && data.symbol !== symbol)) return { ok: false };
    }
    revalidatePath('/plan');
    revalidatePath('/ledger');
    return { ok: true };
}

// A payout is available only once posted and effective. Never use projected ex-dividend cash or another account.
async function readDividendCredits(db: Awaited<ReturnType<typeof connectToDatabase>>, userId: string, account: string, from: string, today: string, mode: 'drip' | 'dca') {
    const rows = await cashFlowModel(db).find({ userId, account, postedDate: { $lte: today }, effectiveDate: { $lte: today },
        $or: [{ postedDate: { $gte: from } }, { effectiveDate: { $gte: from } }] },
        { postedDate: 1, effectiveDate: 1, type: 1, symbol: 1, action: 1, amountCents: 1 }).lean();
    return rows.map(row => ({ date: row.postedDate > row.effectiveDate ? row.postedDate : row.effectiveDate, amount: dividendCashCredit(row, mode) })).filter(r => r.amount !== 0);
}

/** Reconcile an existing ticket with the owner's ledger. This never sends or cancels a broker order. */
export async function reconcileOrderLeg(input: {
    account: string; date: string; version: number; index: number; state: Disposition; fills: string[];
}): Promise<boolean> {
    const userId = await requireUserId();
    if (!input || typeof input.account !== 'string' || typeof input.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.date) ||
        !Number.isSafeInteger(input.version) || !Number.isInteger(input.index) || input.index < 0 || input.index > 2 ||
        !['open', 'cancelled', 'expired'].includes(input.state) || !Array.isArray(input.fills) || input.fills.length > 100 ||
        input.fills.some(id => typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id)) || new Set(input.fills).size !== input.fills.length) return false;
    const etf = await portfolioByRole(userId, 'etf');
    if (!etf || etf.id !== input.account) return false;
    const guide = await getOrderGuide('');
    // Linking a posted fill moves no money, so it stays available while ordering is paused for a statement
    // conflict (L2-F6); any other guide failure still blocks it.
    if ((guide.failed && !guide.reconciliationConflict && !guide.reinvestmentConflict) ||
        guide.version !== input.version || guide.account !== etf.id) return false;
    const ticket = guide.tickets?.find(t => t.date === input.date);
    const leg = ticket?.legs[input.index];
    if (!ticket || !leg) return false;
    if (guide.tickets?.some(t => t.legs.some(l => l !== leg && l.fills.some(id => input.fills.includes(id))))) return false;
    const change = { ...leg, state: input.state, fills: input.fills };
    if (legBalance(ticket, change, guide.executions ?? []).invalid) return false;
    const db = await connectToDatabase();
    const result = await ledgerWrite(db, userId, etf.id, () => behaviorEventModel(db).updateOne({
        userId, type: 'order_placed', ref: ticket.date + ':' + etf.id, 'data.account': etf.id,
    }, { $set: { [`data.ticket.${input.index}`]: change } }).exec(), input.version).catch(error => {
        if (error instanceof LedgerChanged) return null;
        throw error;
    });
    if (!result?.matchedCount) return false;
    revalidatePath('/plan');
    revalidatePath('/ledger');
    return true;
}
