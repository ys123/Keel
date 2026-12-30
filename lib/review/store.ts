import { execution, type Execution } from '@/lib/review/execution';
import { decisionHistory, executionReceipts } from '@/lib/order-decision';
import { visibleEntries } from '@/lib/ledger/visible';
import 'server-only';
import { cache } from 'react';
import { connectToDatabase } from '@/database/mongoose';
import { cashFlowModel, fillModel } from '@/database/models/ledger.model';
import { marketDailyBarModel } from '@/database/models/market-daily-bar.model';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { getBaseRates } from '@/lib/market/base-rates';
import { REFERENCE_SYMBOL } from '@/lib/base-rates';
import { boundaryOf, withMerges } from '@/lib/boundary';
import { readBoundaryChoices } from '@/lib/boundary-store';
import { addDays, isTradingDay, nowInNewYork } from '@/lib/nyse-calendar';
import { readPlanSchedule } from '@/lib/plan-schedule';
import { planBuyDates } from '@/lib/plan-dates';
import { readOrderSettings } from '@/lib/order-settings-store';
import { fillQualityModel } from '@/database/models/fill-quality.model';
import { lastCompleteSession } from '@/lib/market/freshness';
import { getTiingoIexDay } from '@/lib/market/tiingo';
import { getTiingoCredentials } from '@/lib/secrets/api-keys';
import { lastTradingDayOfWeek } from '@/lib/shadow/simulate';
import { MARKUP_HISTORY_DAYS, monthlyPlan } from '@/lib/order-calc';
import { buyDates } from '@/lib/nyse-calendar';
import { recomputedLimit, inPlanBasket, missedBuys, qualityByCycle, qualityRows, vwapFromIntraday, type CycleQuality, type MissedBuy, type QualityBar, type QualityFill, type QualityRow, type QualitySummary } from '@/lib/review/fill-quality';
import { cashEntries, cycleOf, cycleTotals, cycleTotalsByWindow, idleCash, idleTotals, reviewCycles, type CycleBar, type CycleFill, type CycleRow, type CycleTotals, type IdleRow, type WindowTotals, type IdleTotals } from '@/lib/review/cycle';
import { buildSeries, type SeriesBar } from '@/lib/chart/series';
import { readWithholding } from '@/lib/chart/store';
import { distributionDay, ledgerDay, isWithholding } from '@/lib/ledger/value';
import { policyAt, type EtfTarget } from '@/lib/policy';
import { readPolicyVersions } from '@/lib/policy-store';
import { keepByExDate, keptPayments, type WithholdingFlow } from '@/lib/review/withholding';
import type { LedgerAccount } from '@/lib/ledger/types';
import { annualReview, type AnnualEntry, type AnnualReview, type CloseLookup } from '@/lib/review/annual';
import { getPortfolios, portfolioByRole, portfolioNames } from '@/lib/portfolio';

export type CycleReview = {
    rows: CycleRow[];
    totals: CycleTotals;
    /** R55: totals per limit markup window, oldest first (one entry until the window changes) */
    byWindow: WindowTotals[];
    /** "about 80% of buys fall below their price within a month": the symbol's own base rate, else QQQ's */
    touch21: { symbol: string; rate: number } | null;
    /** R50: idle cash per cycle and account, and the basket its opportunity cost is estimated with */
    idle: IdleRow[];
    idleTotals: IdleTotals;
    basket: string[];
    /** R60: Portfolio id → name, for the account column */
    names?: Record<string, string>;
};

/** Stored daily bars only: the review never asks Tiingo for anything (the order card and the daily fill do that). */
export async function readStoredBars(symbols: readonly string[], from: string): Promise<Record<string, CycleBar[]>> {
    if (!symbols.length) return {};
    const db = await connectToDatabase();
    const rows = await marketDailyBarModel(db)
        .find({ symbol: { $in: [...symbols] }, date: { $gte: from } }, { _id: 0, symbol: 1, date: 1, open: 1, close: 1, splitFactor: 1 })
        .sort({ date: 1 }).lean();
    const out: Record<string, CycleBar[]> = {};
    for (const r of rows) if (isTradingDay(r.date)) (out[r.symbol] ??= []).push({ date: r.date, open: r.open, close: r.close, splitFactor: r.splitFactor });
    return out;
}

export async function readReviewFills(userId: string): Promise<CycleFill[]> {
    const db = await connectToDatabase();
    const rows = await fillModel(db).find({ userId, ...await visibleEntries(userId), effectiveDate: { $lte: nowInNewYork().date } }, { account: 1, symbol: 1, effectiveDate: 1, qty: 1, amountCents: 1, feesCents: 1, reinvestment: 1 }).lean();
    return rows.map((f) => ({ account: f.account as LedgerAccount, symbol: f.symbol.toUpperCase(), date: f.effectiveDate, qty: f.qty, amountCents: f.amountCents, feesCents: f.feesCents ?? 0, reinvestment: f.reinvestment }));
}

/** /performance → "Each cycle" (R36). */
export async function getCycleReview(): Promise<CycleReview> {
    const userId = await requireUserIdForRead();
    const [allFills, schedule, allEntries, active] = await Promise.all([readReviewFills(userId), readPlanSchedule(userId), readAnnualEntries(userId), getPortfolios(userId)]);
    const ids = new Set(active.map(p => p.id));
    const fills = allFills.filter(f => ids.has(f.account));
    const entries = allEntries.filter(e => ids.has(e.account));
    const today = nowInNewYork().date;
    const buys = fills.filter((f) => f.qty > 0 && f.amountCents < 0 && !f.reinvestment);
    const symbols = [...new Set(buys.map((f) => f.symbol))];
    const from = buys.reduce((m, f) => (f.date < m ? f.date : m), today);
    // slack before the first fill: its cycle's d1 can be up to a month earlier
    const bars = await readStoredBars(symbols, addDays(from, -40));
    const etf = await portfolioByRole(userId, 'etf');
    const rows = reviewCycles(fills, bars, schedule, today, etf?.id ?? null);
    const history = await readPolicyVersions(userId);
    for (const r of rows) {
        const start = policyAt(history, new Date(r.d1 + 'T12:00:00Z')).current;
        const end = policyAt(history, new Date(r.next + 'T00:00:00Z')).current;
        r.eligible = start?.version === end?.version && (!start ||
            inPlanBasket(r, etf?.id ?? null, start.settings.etfTargets, start.settings.symbol));
    }

    let touch21: CycleReview['touch21'] = null;
    for (const s of [...new Set([...(rows[0] ? [rows[0].symbol] : []), REFERENCE_SYMBOL])]) {
        const r = await getBaseRates(s).catch(() => null);
        if (r?.touch21 != null) { touch21 = { symbol: s, rate: r.touch21 }; break; }
    }
    const cash = cashEntries(entries);
    const firstCash = cash.reduce((m, e) => (e.date < m ? e.date : m), today);
    const basket = await basketOf(userId, buys, etf?.id ?? null);
    const returns = basket.length ? await basketReturns(userId, basket, addDays(firstCash, -40)) : new Map<string, number>();
    const idle = idleCash(cash, schedule, today, returns);
    return { rows, totals: cycleTotals(rows), byWindow: cycleTotalsByWindow(rows), touch21, idle, idleTotals: idleTotals(idle), basket: basket.map((b) => b.symbol), names: await portfolioNames(userId) };
}

/** The ETF basket in force now (R7 weights); without a policy, the symbol bought most. */
async function basketOf(userId: string, buys: readonly CycleFill[], etfId: string | null): Promise<EtfTarget[]> {
    const versions = await readPolicyVersions(userId).catch(() => []);
    const targets = policyAt(versions, new Date()).current?.settings.etfTargets.filter((x) => x.weight > 0) ?? [];
    if (targets.length) return targets;
    const counts = new Map<string, number>();
    for (const f of buys) if (f.account === etfId) counts.set(f.symbol, (counts.get(f.symbol) ?? 0) + 1);
    const top = [...counts].sort((a, b) => b[1] - a[1])[0];
    return top ? [{ symbol: top[0], weight: 10_000 }] : [];
}

/**
 * The basket's after-tax total return per trading day (R27's line with R47's kept shares), weighted by target. A day
 * some symbol has no bar for is left out.
 */
async function basketReturns(userId: string, basket: readonly EtfTarget[], from: string): Promise<Map<string, number>> {
    const db = await connectToDatabase();
    const symbols = basket.map((b) => b.symbol.toUpperCase());
    const [withholding, rows, flows] = await Promise.all([
        readWithholding(userId),
        marketDailyBarModel(db).find({ symbol: { $in: symbols }, date: { $gte: from } }, { _id: 0, symbol: 1, date: 1, open: 1, high: 1, low: 1, close: 1, divCash: 1, splitFactor: 1 }).sort({ date: 1 }).lean(),
        cashFlowModel(db).find({ userId, ...await visibleEntries(userId), account: { $in: (await getPortfolios(userId)).map(p => p.id) }, symbol: { $in: symbols },
            effectiveDate: { $lte: nowInNewYork().date }, postedDate: { $lte: nowInNewYork().date } }, { symbol: 1, postedDate: 1, effectiveDate: 1, amountCents: 1, action: 1, type: 1 }).lean(),
    ]);
    const total = basket.reduce((s, b) => s + b.weight, 0);
    const perSymbol = basket.map((b) => {
        const symbol = b.symbol.toUpperCase();
        const bars: SeriesBar[] = rows.filter((r) => r.symbol === symbol && isTradingDay(r.date))
            .map((r) => ({ date: r.date, open: r.open, high: r.high ?? r.close, low: r.low ?? r.close, close: r.close, divCash: r.divCash || 0, splitFactor: r.splitFactor || 1 }));
        const mine: WithholdingFlow[] = flows.filter((c) => c.symbol?.toUpperCase() === symbol).flatMap((c): WithholdingFlow[] =>
            c.type === 'distribution' ? [{ date: distributionDay(c), amountCents: c.amountCents, kind: 'distribution' }]
                : isWithholding(c.action ?? '') ? [{ date: distributionDay(c), amountCents: c.amountCents, kind: 'withholding' }] : []);
        const points = buildSeries(bars, withholding, keepByExDate(keptPayments(mine), bars).keep);
        const r = new Map<string, number>();
        for (let i = 1; i < points.length; i++) r.set(points[i].date, points[i].trPost / points[i - 1].trPost - 1);
        return { weight: b.weight / total, r };
    });
    const out = new Map<string, number>();
    if (!perSymbol.length) return out;
    for (const d of perSymbol[0].r.keys()) {
        if (!perSymbol.every((p) => p.r.has(d))) continue;
        out.set(d, perSymbol.reduce((s, p) => s + p.weight * p.r.get(d)!, 0));
    }
    return out;
}

/** Every fill and cash flow of the user. Wrapped in React's cache: /performance reads it for both the cycle and the
 *  yearly review in one request. */
export const readAnnualEntries = cache(async (userId: string): Promise<AnnualEntry[]> => {
    const db = await connectToDatabase();
    const [fills, flows] = await Promise.all([
        fillModel(db).find({ userId, ...await visibleEntries(userId), effectiveDate: { $lte: nowInNewYork().date } }, { account: 1, symbol: 1, effectiveDate: 1, qty: 1, amountCents: 1, action: 1, price: 1, note: 1, reinvestment: 1 }).lean(),
        cashFlowModel(db).find({ userId, ...await visibleEntries(userId), effectiveDate: { $lte: nowInNewYork().date },
            $or: [{ amountCents: { $lte: 0 } }, { postedDate: { $lte: nowInNewYork().date } }, { postedDate: { $exists: false } }],
        }, { account: 1, symbol: 1, postedDate: 1, effectiveDate: 1, type: 1, amountCents: 1, action: 1 }).lean(),
    ]);
    return [
        ...fills.map((f) => ({ account: f.account as LedgerAccount, kind: 'fill' as const, date: f.effectiveDate, amountCents: f.amountCents, symbol: f.symbol.toUpperCase(), qty: f.qty, action: f.action, price: f.price, note: f.note, reinvestment: f.reinvestment })),
        ...flows.map((c) => ({ account: c.account as LedgerAccount, kind: 'cash_flow' as const, date: ledgerDay({ ...c, kind: 'cash_flow' }), amountCents: c.amountCents, symbol: (c.symbol ?? '').toUpperCase(), type: c.type, action: c.action })),
    ];
});

/** Annual review already chooses the last trading session. Never silently substitute an older quote. */
export function closeLookup(bars: Readonly<Record<string, readonly CycleBar[]>>): CloseLookup {
    const lookup: CloseLookup = (symbol, date) => {
        const list = bars[symbol];
        if (!list?.length) return null;
        let lo = 0;
        let hi = list.length - 1;
        if (list[0].date > date) return null;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (list[mid].date <= date) lo = mid;
            else hi = mid - 1;
        }
        return list[lo].date === date ? list[lo].close : null;
    };
    lookup.splits = Object.entries(bars).flatMap(([symbol, rows]) => rows
        .filter(b => b.splitFactor != null && b.splitFactor !== 1)
        .map(b => ({ symbol, date: b.date, factor: b.splitFactor! })));
    return lookup;
}

/** /performance → "Each year" (R37). */
export async function getAnnualReview(): Promise<AnnualReview> {
    const userId = await requireUserIdForRead();
    const [all, schedule, portfolios, names] = await Promise.all([readAnnualEntries(userId), readPlanSchedule(userId), getPortfolios(userId), portfolioNames(userId)]);
    // R60: archived Portfolios are left out of the review and its totals (their records stay)
    const ids = portfolios.map((p) => p.id);
    const entries = all.filter((e) => ids.includes(e.account));
    const first = entries.reduce((m, e) => (e.date < m ? e.date : m), '9999-12-31');
    const symbols = [...new Set(entries.filter((e) => e.kind === 'fill' && e.symbol).map((e) => e.symbol!))];
    const bars = await readStoredBars(symbols, addDays(first, -10));
    return {
        ...annualReview({ entries, close: closeLookup(bars), today: nowInNewYork().date, closed: schedule.closed, accounts: ids.filter((id) => entries.some((e) => e.account === id)) }),
        names,
    };
}

// ---- R56: fill quality ----

export type FillQualityView = {
    executions?: Execution[];
    linkedFills?: string[];
    rows: QualityRow[];
    missed: MissedBuy[];
    cycles: CycleQuality[];
    total: QualitySummary;
    /** IEX averages are only worked out on Tiingo Power */
    iex: boolean;
    /** cycle key of every fill and missed date */
    cycleOf: Record<string, string>;
    /** R60: Portfolio id → name */
    names?: Record<string, string>;
};

/** Most IEX days fetched per page load (one request each; the rest wait for the next load). */
export const IEX_FETCHES_PER_LOAD = 5;
/** IEX averages are only tried for fills from the last year. */
const IEX_DAYS = 366;

async function readQualityBars(symbols: readonly string[], from: string): Promise<Record<string, QualityBar[]>> {
    if (!symbols.length) return {};
    const db = await connectToDatabase();
    const rows = await marketDailyBarModel(db)
        .find({ symbol: { $in: [...symbols] }, date: { $gte: from } }, { _id: 0, symbol: 1, date: 1, open: 1, high: 1, low: 1, close: 1, divCash: 1, splitFactor: 1 })
        .sort({ date: 1 }).lean();
    const out: Record<string, QualityBar[]> = {};
    for (const r of rows) if (isTradingDay(r.date)) (out[r.symbol] ??= []).push({ date: r.date, open: r.open, high: r.high ?? r.close, low: r.low ?? r.close, close: r.close, divCash: r.divCash, splitFactor: r.splitFactor });
    return out;
}

/**
 * The stored IEX average per fill id. On Power, fills of a finished session without a row get one attempt each (at
 * most IEX_FETCHES_PER_LOAD per load): the day's 5-minute IEX bars are fetched, averaged, and only that number is
 * written. Starter never fetches.
 */
async function iexAverages(userId: string, fills: readonly QualityFill[], power: boolean, today: string): Promise<Map<string, number | null>> {
    const db = await connectToDatabase();
    const Quality = fillQualityModel(db);
    const stored = await Quality.find({ userId }, { _id: 0, fillId: 1, iexVwap: 1 }).lean();
    const out = new Map(stored.map((r) => [r.fillId, r.iexVwap ?? null]));
    if (!power) return out;
    const done = lastCompleteSession();
    const since = addDays(today, -IEX_DAYS);
    const todo = fills.filter((f) => f.qty > 0 && !out.has(f.id) && f.date <= done && f.date >= since).slice(0, IEX_FETCHES_PER_LOAD);
    for (const f of todo) {
        const bars = await getTiingoIexDay(f.symbol, f.date).catch(() => null);
        // null = the request failed (budget, 429, network, no key): nothing is written, so the next load tries again.
        // Only an answer is final, and an answer with no volume stores null ("tried, nothing").
        if (bars === null) break;
        const iexVwap = vwapFromIntraday(bars);
        await Quality.updateOne(
            { userId, fillId: f.id },
            { $setOnInsert: { userId, fillId: f.id, symbol: f.symbol, date: f.date, iexVwap, attemptedAt: new Date() } },
            { upsert: true },
        ).catch(() => {});
        out.set(f.id, iexVwap);
    }
    return out;
}

/** /performance → "Each cycle" → fill quality, and the markers on /ledger (R56). Cached per request. fetchIex false
 *  (/ledger) only reads the stored IEX averages, so the ledger never waits on Tiingo. */
export const getFillQuality = cache(async (fetchIex: boolean = true): Promise<FillQualityView> => {
    const userId = await requireUserIdForRead();
    const db = await connectToDatabase();
    const [raw, schedule, settings, versions, creds] = await Promise.all([
        fillModel(db).find({ userId, ...await visibleEntries(userId), effectiveDate: { $lte: nowInNewYork().date }, qty: { $gt: 0 }, amountCents: { $lt: 0 }, reinvestment: { $ne: true } }, { account: 1, symbol: 1, effectiveDate: 1, qty: 1, price: 1, brokerOrderId: 1, executionTime: 1 }).lean(),
        readPlanSchedule(userId),
        readOrderSettings(userId),
        readPolicyVersions(userId).catch(() => []),
        getTiingoCredentials().catch(() => ({ key: null, plan: 'starter' as const })),
    ]);
    const today = nowInNewYork().date;
    const fills: QualityFill[] = raw.map((f) => ({ id: String(f._id), brokerOrderId: f.brokerOrderId, executionTime: f.executionTime, account: f.account as LedgerAccount, symbol: f.symbol.toUpperCase(), date: f.effectiveDate, qty: f.qty, price: f.price }));
    // R60: the plan's buys are the ETF Portfolio's (Schwab before)
    const etfId = (await portfolioByRole(userId, 'etf'))?.id ?? null;
    const schwab = fills.filter((f) => f.account === etfId);
    const baskets = new Set(versions.flatMap((v) => v.settings.etfTargets.map((x) => x.symbol.toUpperCase())));
    const decisions = await decisionHistory(userId, etfId);
    const receipts = etfId && decisions.size ? await executionReceipts(userId,etfId,new Set(schwab.map(f=>f.id))) : [];
    const executions = [...decisions.values()].flatMap(d => d?.placed ? d.legs.map((leg,i) => execution(d,leg,i,receipts)) : []);
    const linked = new Map(receipts.filter(r=>r.fillId && r.qty).map(r=>[r.fillId,r]));
    const ruleAt = (date: string) => policyAt(versions, new Date(date + 'T12:00:00Z')).current?.settings;
    const plannedSymbol = (date: string) => {
        if (decisions.has(date)) return decisions.get(date)?.symbol ?? '';
        const s = ruleAt(date);
        const targets = s?.etfTargets.filter(t => t.weight > 0) ?? [];
        if (targets.length > 1) return '';
        if (s) return (targets[0]?.symbol ?? s.symbol).toUpperCase();
        const start = cycleOf(date,schedule);
        if (!settings.month[start.key]) return '';
        // A legacy plan may be estimated from a dated selection or a single
        // symbol already purchased earlier in this cycle. Never look forward.
        if (settings.savedAt && settings.savedAt < date + 'T12:00:00Z') return settings.sym.toUpperCase();
        const preceding = new Set(schwab.filter(f => f.date >= start.d1 && f.date < date).map(f => f.symbol));
        return preceding.size === 1 ? [...preceding][0] : '';
    };

    // Planned buy dates from the first Schwab buy's cycle, whose week has ended
    const firstBuy = schwab.reduce((m, f) => (f.date < m ? f.date : m), '9999-12-31');
    const done = lastCompleteSession();
    const first = [...decisions.keys()].reduce((a,b) => a < b ? a : b, firstBuy);
    const fromCycle = first < '9999' ? cycleOf(first, schedule).d1 : '9999-12-31';
    const choices = await readBoundaryChoices(userId);
    const weekEnd = (d: string) => lastTradingDayOfWeek(d, schedule.closed);
    const candidates = [...new Set([...planBuyDates(today, schedule), ...decisions.keys()])].sort().filter(d => d >= fromCycle && weekEnd(d) <= done &&
        !(choices[d] === 'merge' && boundaryOf(d, schedule.closed, schedule.funding)?.last === d));

    const symbols = [...new Set([...fills.map((f) => f.symbol), ...candidates.map(plannedSymbol).filter(Boolean)])];
    const earliest = [first, ...fills.map((f) => f.date)].reduce((m, d) => (d < m ? d : m), today);
    const bars = await readQualityBars(symbols, addDays(earliest, -MARKUP_HISTORY_DAYS));
    const iex = await iexAverages(userId, fills, fetchIex && creds.plan === 'power' && !!creds.key, today);

    const plannedAmount = (date: string, limitCents: number) => {
        const c = cycleOf(date, schedule);
        const M = Math.round(Number(settings.month[c.key] ?? '') * 100);
        if (!(M > 0)) return null;
        const projected = withMerges((key, dates) => monthlyPlan(Math.round(Number(settings.month[key] || 0) * 100), dates, limitCents),
            schedule.closed, schedule.funding, choices);
        return projected(c.key, buyDates(c.year, c.month, schedule.closed, schedule.funding))[date]?.amount ?? 0;
    };
    const plannedDates = candidates.filter(d => {
        if (decisions.has(d)) return true;
        const limit = recomputedLimit(bars[plannedSymbol(d)] ?? [], d, 'etf');
        return !limit || plannedAmount(d, limit.L) !== 0;
    });
    const plannedFill = (f: QualityFill) => {
        if (f.account !== etfId) return false;
        if (linked.has(f.id)) return true;
        if (decisions.has(f.date)) return decisions.get(f.date)?.symbol === f.symbol;
        const targets = ruleAt(f.date)?.etfTargets;
        return inPlanBasket(f, etfId, targets, plannedSymbol(f.date));
    };
    const recordedLimit = (f: QualityFill) => {
        const receipt = linked.get(f.id);
        if (receipt) {
            const leg = executions.find(e => e.ref === receipt.ref && e.leg === receipt.leg);
            return leg && leg.status !== 'unknown' ? Math.round(leg.price * 100) : null;
        }
        if (f.account !== etfId) return undefined;
        if (!decisions.has(f.date)) {
            if (!plannedDates.includes(f.date) && weekEnd(f.date) <= done) return null;
            const policy = ruleAt(f.date);
            if ((policy?.etfTargets.length ?? 0) > 1 || policy?.orderType === 'ladder') return null;
            return undefined;
        }
        const d = decisions.get(f.date);
        if (!d || d.symbol !== f.symbol || d.legs.length !== 1 || d.placed) return null;
        const leg = d.legs[0];
        const buys = schwab.filter(r => r.date === f.date && r.symbol === f.symbol);
        const qty = Math.round(buys.reduce((sum,r) => sum + r.qty, 0) * 1e6) / 1e6;
        if (leg.mode === 'amt' ? buys.reduce((s,b) => s + b.qty * b.price * 100, 0) > leg.amount + .5 :
            qty > (leg.mode === 'frac' ? leg.qh / 100 : leg.n)) return null;
        return leg.L;
    };
    const rows = qualityRows(fills, bars, iex, (s) => (baskets.has(s) || schwab.some(f => f.symbol === s) ? 'etf' : 'stock'), plannedFill, recordedLimit);
    const missed = missedBuys({ dates: plannedDates, weekEnd, fills: schwab, barsBySymbol: bars, plannedSymbol, plannedAmount,
        legs: d => decisions.has(d) ? decisions.get(d)?.legs ?? null : undefined,
        mode: d => ({ shares: ruleAt(d)?.shares ?? 'whole', ladder: ruleAt(d)?.orderType === 'ladder' }),
    });
    const keyOf = new Map<string, string>();
    const cycleKey = (d: string) => {
        let k = keyOf.get(d);
        if (k === undefined) keyOf.set(d, (k = cycleOf(d, schedule).key));
        return k;
    };
    const { cycles, total } = qualityByCycle(rows, missed, plannedDates, cycleKey);
    return { executions, linkedFills: [...linked.keys()].filter((id): id is string => !!id), rows, missed, cycles, total, iex: creds.plan === 'power', cycleOf: Object.fromEntries(keyOf), names: await portfolioNames(userId) };
});
