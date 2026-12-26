'use server';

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
import { WITHHOLDING_PATTERN } from '@/lib/ledger/value';
import { rolloverMode, validReserve, type OpeningCash, type RolloverMode } from '@/lib/ledger/rollover';
import { dividendCredit, type BudgetActivity } from '@/lib/order-budget';
import { dividendCashCredit, reinvestmentMode, SCHWAB_REINVEST_DIVIDEND, SCHWAB_REINVEST_SHARES, type ReinvestmentMode } from '@/lib/ledger/reinvestment';
import { parseCents } from '@/lib/ledger/money';
import { buyWeekEnd } from '@/lib/calendar/month';
import { cycleOfDate, cycleStart, nowInNewYork, shiftMonth, type FundingSchedule } from '@/lib/nyse-calendar';
import { prefillAmount, sanitizeOrderSettings, SYMBOL_RE, weekBuyDate, type OrderSettings, type Prefill } from '@/lib/order-settings';
import { portfolioByRole } from '@/lib/portfolio';
import { legacyImportFilter, type PortfolioSource } from '@/lib/portfolio-rules';

/** The stored settings, or null when this user has none yet (the browser then migrates its old copy). */
export async function getOrderSettings(): Promise<OrderSettings | null> {
    try {
        const userId = await requireUserIdForRead();
        const db = await connectToDatabase();
        const row = await orderSettingsModel(db).findOne({ userId }, { settings: 1 }).lean();
        return row ? sanitizeOrderSettings(row.settings) : null;
    } catch {
        return null;
    }
}

export async function saveOrderSettings(raw: unknown): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    const settings = sanitizeOrderSettings(raw);
    const db = await connectToDatabase();
    // R66: the order card saves only what it records (amounts, cash typed, closes typed, the symbol picked). Extra
    // closed days are a setting, changed in Profile (saveMarketClosures): a card open in another tab must not write
    // its old copy back. They are written here only once, when the first save brings the browser's old copy up.
    // plan / mode are retired: the investment policy (or DEFAULT_POLICY) decides the order type and shares.
    const { month, over, sym, manual, recent, closed } = settings;
    await orderSettingsModel(db).updateOne(
        { userId },
        { $set: { 'settings.month': month, 'settings.over': over, 'settings.sym': sym, 'settings.manual': manual, 'settings.recent': recent }, $setOnInsert: { 'settings.closed': closed } },
        { upsert: true },
    );
    return { ok: true };
}

export type OrderGuide = {
    cycleKey: string | null;
    prefill: Prefill;
    buyDate: string | null;   // this week's buy
    placed: boolean;          // step 2: the user said the order is placed
    filled: boolean;          // step 3: a fill of the card's symbol in the ledger that week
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
    reinvestmentMode?: ReinvestmentMode;
    rolloverMode?: RolloverMode;
    cashReserveCents?: number;
    opening?: OpeningCash;
    reinvestmentConflict?: boolean;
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
        const needsImport = source === 'schwab_csv' || (source === 'ibkr_flex' &&
            (mode !== 'off' || reinvestmentMode(etf.reinvestmentMode) !== 'cash'));
        const [lastImportRow, balance, debits, marks, credits, conflict] = await Promise.all([
            needsImport ? ledgerImportModel(db).findOne({ userId, ...legacyImportFilter(account), source }, { createdAt: 1 }).sort({ createdAt: -1 }).lean() : Promise.resolve(null),
            accountCash(db, userId, account, today, mode !== 'off' && cyc ? { start: cyc.dates[0], month: cyc.key + '-01' } : undefined),
            fillModel(db).find({ userId, account, qty: { $gt: 0 }, amountCents: { $lt: 0 }, effectiveDate: { $gte: from, $lte: today } },
                { effectiveDate: 1, symbol: 1, amountCents: 1, reinvestment: 1, _id: 0 }).lean(),
            behaviorEventModel(db).find({ userId, type: 'order_placed', ref: { $gte: from, $lte: cyc?.next ?? today } },
                { ref: 1, data: 1, _id: 0 }).lean(),
            etf.reinvestmentMode === 'dca' || etf.reinvestmentMode === 'drip' ? readDividendCredits(db, userId, account, from, today) : Promise.resolve([]),
            cashFlowModel(db).exists({ userId, account, $or: [{ action: SCHWAB_REINVEST_SHARES }, { action: SCHWAB_REINVEST_DIVIDEND, type: { $ne: 'distribution' } }] }),
        ]);
        if (conflict) return { ...empty, failed: true, reinvestmentConflict: true };
        const { cash, opening } = balance;
        if ((cash !== null && !Number.isSafeInteger(cash)) || debits.some(f => !Number.isSafeInteger(f.amountCents)) || credits.some(c => !Number.isSafeInteger(c.amount))) {
            return { ...empty, failed: true };
        }
        const activity: BudgetActivity = {
            from, asOf: today,
            buys: debits.filter(f => !f.reinvestment).map(f => ({ date: f.effectiveDate, symbol: f.symbol, spent: -f.amountCents })),
            reinvestments: debits.filter(f => f.reinvestment).map(f => ({ date: f.effectiveDate, spent: -f.amountCents })),
            dividendCredits: credits,
            placed: marks.filter(m => !m.data?.account || m.data.account === account).map(m => ({
                date: m.ref!, symbol: String(m.data?.symbol ?? ''), ladder: m.data?.ladder === true,
                carry: typeof m.data?.carry === 'number' && m.data.carry > 0 ? m.data.carry : 0,
            })),
        };
        const filled = !!buyDate && !!end && activity.buys.some(f => f.symbol === sym && f.date >= buyDate && f.date < end);
        const placed = filled || activity.placed.some(m => m.date === buyDate);
        const lastImport = lastImportRow ? nowInNewYork(new Date(lastImportRow.createdAt)).date : null;
        const imports = needsImport ? importState(lastImport, today) : { state: 'ok' as const, days: null };
        return { account, source: etf.source, rolloverMode: mode, cashReserveCents, opening, lastImportAt: lastImportRow ? new Date(lastImportRow.createdAt).toISOString() : null, cycleKey: cyc?.key ?? null, prefill, buyDate, placed, filled, lastImport, importState: imports, cashCents: cash, noPortfolio: false, reinvestmentMode: reinvestmentMode(etf.reinvestmentMode), activity, next: cyc?.next };
    } catch {
        return { ...empty, failed: true };
    }
}

/** Step 2: "I've placed this week's order" (logged once per buy date in behavior_events). */
export async function markOrderPlaced(buyDate: string, symbol: string, details?: { carry: number; ladder: boolean }): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    const date = buyDate;
    const carry = details?.carry ?? 0;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        typeof symbol !== 'string' || !SYMBOL_RE.test(symbol) ||
        !Number.isSafeInteger(carry) || carry < 0 ||
        (details !== undefined && typeof details?.ladder !== 'boolean')) return { ok: false };
    const [settings, etf, choices] = await Promise.all([
        readOrderSettings(userId), portfolioByRole(userId, 'etf'), readBoundaryChoices(userId),
    ]);
    const { funding, closed } = await readPlanSchedule(userId, settings);
    if (!etf || !cycleOfDate(date, closed, funding)) return { ok: false };
    const today = nowInNewYork().date;
    if (date !== guideWindow(today, closed, funding, choices).buyDate) return { ok: false };
    const db = await connectToDatabase();
    const guide = await getOrderGuide(symbol);
    if (guide.failed) return { ok: false };
    if (carry > 0) {
        // A client cannot arbitrarily increase the new cycle's budget with a carry credit.
        const boundary = boundaryOf(date, closed, funding);
        if (boundary?.d1 !== date || !isMerged(boundary, choices)) return { ok: false };
        const prev = boundary.lastCycle;
        const principal = parseCents(settings.month[prev.key]) ?? 0;
        const [rows, credits] = await Promise.all([
            fillModel(db).find({ userId, account: etf.id, qty: { $gt: 0 }, amountCents: { $lt: 0 }, effectiveDate: { $gte: prev.dates[0], $lt: date, $lte: today } }, { effectiveDate: 1, amountCents: 1, reinvestment: 1 }).lean(),
            etf.reinvestmentMode === 'dca' ? readDividendCredits(db, userId, etf.id, prev.dates[0], today) : Promise.resolve([]),
        ]);
        const spent = rows.filter(f => !f.reinvestment).reduce((s, f) => s - f.amountCents, 0);
        const credit = etf.reinvestmentMode === 'dca' && guide.importState.state === 'ok' && guide.cashCents !== null ? dividendCredit({ asOf: today, from: prev.dates[0], buys: [], placed: [], dividendCredits: credits,
            reinvestments: rows.filter(f => f.reinvestment).map(f => ({ date: f.effectiveDate, spent: -f.amountCents })) }, prev.dates[0], boundary.last) : 0;
        if (!Number.isSafeInteger(spent) || !Number.isSafeInteger(credit) || carry > principal + credit - spent) return { ok: false };
    }
    await behaviorEventModel(db).updateOne(
        { userId, type: 'order_placed', ref: date },
        { $setOnInsert: { at: new Date(), date, data: { account: etf.id, carry, ladder: details?.ladder === true, symbol } } },
        { upsert: true },
    );
    revalidatePath('/plan');
    return { ok: true };
}

// A payout is available only once posted and effective. Never use projected ex-dividend cash or another account.
async function readDividendCredits(db: Awaited<ReturnType<typeof connectToDatabase>>, userId: string, account: string, from: string, today: string) {
    const rows = await cashFlowModel(db).find({ userId, account, postedDate: { $lte: today }, effectiveDate: { $lte: today },
        $or: [{ postedDate: { $gte: from } }, { effectiveDate: { $gte: from } }] },
        { postedDate: 1, effectiveDate: 1, type: 1, symbol: 1, action: 1, amountCents: 1 }).lean();
    return rows.map(row => ({ date: row.postedDate > row.effectiveDate ? row.postedDate : row.effectiveDate, amount: dividendCashCredit(row) })).filter(r => r.amount !== 0);
}

// One aggregation per collection, scoped exactly like the account balance. Only
// totals cross the server boundary. Never feed a rollover back into the ledger.
async function accountCash(db: Awaited<ReturnType<typeof connectToDatabase>>, userId: string, account: string,
    today: string, cycle?: { start: string; month: string }): Promise<{ cash: number | null; opening?: OpeningCash }> {
    type Totals = { total: number; opening: number; principal: number; income: number };
    const match = { $match: { userId, account, effectiveDate: { $lte: today } } };
    const debit = { $lt: ['$amountCents', 0] };
    // Keep debits conservative. Positive amounts cannot fund an order before posting.
    const posted = { $ifNull: ['$postedDate', '$effectiveDate'] };
    const booked = { $or: [debit, { $lte: [posted, today] }] };
    const total = { $sum: { $cond: [booked, '$amountCents', 0] } };
    const before = { $and: [booked, { $lt: ['$effectiveDate', cycle?.start] }, { $or: [debit, { $lt: [posted, cycle?.start] }] }] };
    // Deposits from the first of the month can already be in prefillAmount,
    // even when the first scheduled buy falls much later in that month.
    const deposit = { $eq: ['$type', 'deposit'] };
    const oldFlow = { $and: [before, { $or: [debit, { $not: [deposit] },
        { $and: [{ $lt: ['$effectiveDate', cycle?.month] }, { $lt: [posted, cycle?.month] }] }] }] };
    const income = { $or: [{ $eq: ['$type', 'distribution'] }, { $and: [{ $eq: ['$type', 'other'] },
        { $regexMatch: { input: { $ifNull: ['$action', ''] }, regex: WITHHOLDING_PATTERN } }] }] };
    const drip = { $eq: ['$reinvestment', true] };
    const sumIf = (...conditions: object[]) => ({ $sum: { $cond: [{ $and: conditions }, '$amountCents', 0] } });
    const [[fills], [flows]] = await Promise.all([
        fillModel(db).aggregate<Totals>([match, { $group: { _id: null, total, ...(cycle && {
            opening: sumIf(before), principal: sumIf(before, debit, { $not: [drip] }), income: sumIf(before, debit, drip),
        }) } }]),
        cashFlowModel(db).aggregate<Totals>([match, { $group: { _id: null, total, ...(cycle && {
            opening: sumIf(oldFlow), principal: sumIf(oldFlow, { $or: [deposit, debit] }, { $not: [income] }), income: sumIf(oldFlow, income),
        }) } }]),
    ]);
    const sum = (k: keyof Totals) => (flows?.[k] ?? 0) + (fills?.[k] ?? 0);
    const cash = fills || flows ? sum('total') : null;
    if (!cycle) return { cash };
    const balance = Math.max(0, sum('opening'));
    const principal = Math.min(balance, Math.max(0, sum('principal')));
    const dividends = Math.min(balance - principal, Math.max(0, sum('income')));
    if (![balance, principal, dividends].every(Number.isSafeInteger)) throw new Error('Invalid opening balance');
    return { cash, opening: { start: cycle.start, principal, dividends, other: balance - principal - dividends } };
}
