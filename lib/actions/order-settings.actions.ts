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
import { boundaryOf, isMerged, orderCycle } from '@/lib/boundary';
import { addDays, currentCycle, cycleOfDate, nowInNewYork } from '@/lib/nyse-calendar';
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
};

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
        const week = weekBuyDate(today, closed, funding);
        const b = week ? boundaryOf(week, closed, funding) : null;
        const buyDate = b && b.last === week && isMerged(b, choices) ? b.d1 : week;
        let prefill: Prefill = null;
        if (cyc) {
            const deposits = await cashFlowModel(db).find({ userId, account, type: 'deposit', effectiveDate: { $gte: `${cyc.key}-01` } }, { effectiveDate: 1, amountCents: 1 }).lean();
            const next = currentCycle(addDays(cyc.dates.at(-1)!, 1), closed, funding);
            prefill = prefillAmount(cyc, settings.month, deposits.map((d) => ({ date: d.effectiveDate, amountCents: d.amountCents })), next?.dates[0]);
        }
        let placed = false;
        let filled = false;
        if (buyDate) {
            const weekEnd = addDays(buyDate, 7 - ((new Date(`${buyDate}T00:00:00Z`).getUTCDay() + 6) % 7));
            const [mark, fill] = await Promise.all([
                behaviorEventModel(db).exists({ userId, type: 'order_placed', ref: buyDate }),
                fillModel(db).exists({ userId, account, symbol: sym, qty: { $gt: 0 }, effectiveDate: { $gte: buyDate, $lt: weekEnd } }),
            ]);
            filled = !!fill;
            placed = !!mark || filled;
        }
        // R39: the card's guards: the ETF Portfolio's last import (a manual Portfolio has none: no import guard) and cash
        const [lastImportRow, cash] = await Promise.all([
            etf.source === 'schwab_csv' ? ledgerImportModel(db).findOne({ userId, ...legacyImportFilter(account), source: 'schwab_csv' }, { createdAt: 1 }).sort({ createdAt: -1 }).lean() : Promise.resolve(null),
            accountCash(db, userId, account),
        ]);
        const lastImport = lastImportRow ? nowInNewYork(new Date(lastImportRow.createdAt)).date : null;
        const imports = etf.source === 'schwab_csv' ? importState(lastImport, today) : { state: 'ok' as const, days: null };
        return { cycleKey: cyc?.key ?? null, prefill, buyDate, placed, filled, lastImport, importState: imports, cashCents: cash, noPortfolio: false };
    } catch {
        return empty;
    }
}

/** Step 2: "I've placed this week's order" (logged once per buy date in behavior_events). */
export async function markOrderPlaced(buyDate: string, symbol: string): Promise<{ ok: boolean }> {
    const userId = await requireUserId();
    const date = String(buyDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false };
    const { funding, closed } = await readPlanSchedule(userId);
    if (!cycleOfDate(date, closed, funding)) return { ok: false };
    const db = await connectToDatabase();
    await behaviorEventModel(db).updateOne(
        { userId, type: 'order_placed', ref: date },
        { $setOnInsert: { at: new Date(), date, data: { symbol: SYMBOL_RE.test(String(symbol)) ? String(symbol) : '' } } },
        { upsert: true },
    );
    revalidatePath('/plan');
    return { ok: true };
}

/** The ETF Portfolio's cash in the ledger: every fill and cash flow summed (lib/ledger/derive), or null with nothing in it. */
async function accountCash(db: Awaited<ReturnType<typeof connectToDatabase>>, userId: string, account: string): Promise<number | null> {
    const sum = (rows: { _id: null; total: number; n: number }[]) => rows[0] ?? { total: 0, n: 0 };
    const [f, c] = await Promise.all([
        fillModel(db).aggregate<{ _id: null; total: number; n: number }>([{ $match: { userId, account } }, { $group: { _id: null, total: { $sum: '$amountCents' }, n: { $sum: 1 } } }]),
        cashFlowModel(db).aggregate<{ _id: null; total: number; n: number }>([{ $match: { userId, account } }, { $group: { _id: null, total: { $sum: '$amountCents' }, n: { $sum: 1 } } }]),
    ]);
    const a = sum(f);
    const b = sum(c);
    return a.n + b.n === 0 ? null : a.total + b.total;
}
