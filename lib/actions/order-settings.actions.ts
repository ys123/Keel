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
import type { BudgetActivity } from '@/lib/order-budget';
import { parseCents } from '@/lib/ledger/money';
import { buyWeekEnd } from '@/lib/calendar/month';
import { addDays, currentCycle, cycleOfDate, cycleStart, nowInNewYork, shiftMonth, type FundingSchedule } from '@/lib/nyse-calendar';
import { prefillAmount, sanitizeOrderSettings, SYMBOL_RE, weekBuyDate, type OrderSettings, type Prefill } from '@/lib/order-settings';
import { portfolioByRole } from '@/lib/portfolio';
import { legacyImportFilter } from '@/lib/portfolio-rules';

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
    lastImport: string | null; // the last Schwab CSV import, New York date
    importState: ImportState;
    cashCents: number | null; // the ETF Portfolio's cash in the ledger; null with nothing in it
    /** R60: the user has no ETF Portfolio: the card says to set one up in Profile → Portfolio */
    noPortfolio?: boolean;
    activity?: BudgetActivity;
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
        if (cyc) {
            const deposits = await cashFlowModel(db).find({ userId, account, type: 'deposit', effectiveDate: { $gte: `${cyc.key}-01` } }, { effectiveDate: 1, amountCents: 1 }).lean();
            const next = currentCycle(addDays(cyc.dates.at(-1)!, 1), closed, funding);
            prefill = prefillAmount(cyc, settings.month, deposits.map((d) => ({ date: d.effectiveDate, amountCents: d.amountCents })), next?.dates[0]);
        }
        // Include the preceding cycle for an explicitly merged boundary week. Keep only
        // buy debits and placement facts for this user's ETF account, never another role.
        const from = cyc ? cycleStart(...shiftMonth(cyc.year, cyc.month, -1), closed, funding) : today;
        const [lastImportRow, cash, debits, marks] = await Promise.all([
            etf.source === 'schwab_csv' ? ledgerImportModel(db).findOne({ userId, ...legacyImportFilter(account), source: 'schwab_csv' }, { createdAt: 1 }).sort({ createdAt: -1 }).lean() : Promise.resolve(null),
            accountCash(db, userId, account, today),
            fillModel(db).find({ userId, account, qty: { $gt: 0 }, amountCents: { $lt: 0 }, effectiveDate: { $gte: from, $lte: today } },
                { effectiveDate: 1, symbol: 1, amountCents: 1, _id: 0 }).lean(),
            behaviorEventModel(db).find({ userId, type: 'order_placed', ref: { $gte: from, $lte: cyc?.next ?? today } },
                { ref: 1, data: 1, _id: 0 }).lean(),
        ]);
        if ((cash !== null && !Number.isSafeInteger(cash)) || debits.some(f => !Number.isSafeInteger(f.amountCents))) {
            return { ...empty, failed: true };
        }
        const activity: BudgetActivity = {
            from, asOf: today,
            buys: debits.map(f => ({ date: f.effectiveDate, symbol: f.symbol, spent: -f.amountCents })),
            placed: marks.filter(m => !m.data?.account || m.data.account === account).map(m => ({
                date: m.ref!, symbol: String(m.data?.symbol ?? ''), ladder: m.data?.ladder === true,
                carry: typeof m.data?.carry === 'number' && m.data.carry > 0 ? m.data.carry : 0,
            })),
        };
        const filled = !!buyDate && !!end && activity.buys.some(f => f.symbol === sym && f.date >= buyDate && f.date < end);
        const placed = filled || activity.placed.some(m => m.date === buyDate);
        const lastImport = lastImportRow ? nowInNewYork(new Date(lastImportRow.createdAt)).date : null;
        const imports = etf.source === 'schwab_csv' ? importState(lastImport, today) : { state: 'ok' as const, days: null };
        return { cycleKey: cyc?.key ?? null, prefill, buyDate, placed, filled, lastImport, importState: imports, cashCents: cash, noPortfolio: false, activity, next: cyc?.next };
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
    if (carry > 0) {
        // A client cannot arbitrarily increase the new cycle's budget with a carry credit.
        const boundary = boundaryOf(date, closed, funding);
        if (boundary?.d1 !== date || !isMerged(boundary, choices)) return { ok: false };
        const prev = boundary.lastCycle;
        const principal = parseCents(settings.month[prev.key]) ?? 0;
        const spent = await fillModel(db).aggregate<{ total: number }>([
            { $match: { userId, account: etf.id, qty: { $gt: 0 }, amountCents: { $lt: 0 },
                effectiveDate: { $gte: prev.dates[0], $lt: date, $lte: today } } },
            { $group: { _id: null, total: { $sum: '$amountCents' } } },
        ]);
        if (carry > principal + (spent[0]?.total ?? 0)) return { ok: false };
    }
    await behaviorEventModel(db).updateOne(
        { userId, type: 'order_placed', ref: date },
        { $setOnInsert: { at: new Date(), date, data: { account: etf.id, carry, ladder: details?.ladder === true, symbol } } },
        { upsert: true },
    );
    revalidatePath('/plan');
    return { ok: true };
}

/** The ETF Portfolio's cash in the ledger: every fill and cash flow summed (lib/ledger/derive), or null with nothing in it. */
async function accountCash(db: Awaited<ReturnType<typeof connectToDatabase>>, userId: string, account: string, today: string): Promise<number | null> {
    const sum = (rows: { _id: null; total: number; n: number }[]) => rows[0] ?? { total: 0, n: 0 };
    const [f, c] = await Promise.all([
        fillModel(db).aggregate<{ _id: null; total: number; n: number }>([{ $match: { userId, account, effectiveDate: { $lte: today } } }, { $group: { _id: null, total: { $sum: '$amountCents' }, n: { $sum: 1 } } }]),
        cashFlowModel(db).aggregate<{ _id: null; total: number; n: number }>([{ $match: { userId, account, effectiveDate: { $lte: today } } }, { $group: { _id: null, total: { $sum: '$amountCents' }, n: { $sum: 1 } } }]),
    ]);
    const a = sum(f);
    const b = sum(c);
    return a.n + b.n === 0 ? null : a.total + b.total;
}
