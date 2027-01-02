import { ledgerVersion, checkLedgerVersion } from '@/lib/ledger/revision';
import 'server-only';
import type { connectToDatabase } from '@/database/mongoose';
import { cashFlowModel, fillModel, ledgerImportModel, ledgerStatementModel } from '@/database/models/ledger.model';
import { settlementEvidence } from './settlement-evidence';
import { contradictoryFill } from './derive';
import { reconcileAt } from '@/lib/ledger/reconcile-history';
import { WITHHOLDING_PATTERN } from '@/lib/ledger/value';
import type { OpeningCash } from '@/lib/ledger/rollover';

// One aggregation per collection, scoped exactly like the account balance. Only
// totals cross the server boundary. Never feed a rollover back into the ledger.
export async function accountCash(db: Awaited<ReturnType<typeof connectToDatabase>>, userId: string, account: string,
    today: string, cycle?: { start: string; month: string }): Promise<{ cash: number | null; opening?: OpeningCash; unreconciled?: boolean; contradictoryFill?: boolean }> {
    const version = await ledgerVersion(db, userId, account);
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
    const income = { $or: [{ $eq: ['$type', 'distribution'] }, { $and: [{ $eq: ['$type', 'other'] },
        { $regexMatch: { input: { $ifNull: ['$action', ''] }, regex: WITHHOLDING_PATTERN } }] }] };
    // Reserve debits immediately in total cash. Attribute distributions and
    // taxes to opening cash only if posted before the boundary, just as in
    // the in-cycle dividend credits. A late tax must not reduce both pools.
    const oldFlow = { $and: [before, { $or: [{ $not: [income] }, { $lt: [posted, cycle?.start] }] },
        { $or: [debit, { $not: [deposit] },
            { $and: [{ $lt: ['$effectiveDate', cycle?.month] }, { $lt: [posted, cycle?.month] }] }] }] };
    const drip = { $eq: ['$reinvestment', true] };
    const sumIf = (...conditions: object[]) => ({ $sum: { $cond: [{ $and: conditions }, '$amountCents', 0] } });
    // A DRIP debit belongs to the cycle it posted in, like its dividend
    // (C-01): effective before the boundary but posted after it must not
    // eat opening principal/other while the credit lands in-cycle.
    const dripPostedBefore = { $or: [{ $not: [drip] }, { $lt: [posted, cycle?.start] }] };
    const [[fills], [flows]] = await Promise.all([
        fillModel(db).aggregate<Totals>([match, { $group: { _id: null, total, ...(cycle && {
            opening: sumIf(before, dripPostedBefore), principal: sumIf(before, debit, { $not: [drip] }),
            income: sumIf(before, debit, drip, { $lt: [posted, cycle?.start] }),
        }) } }]),
        cashFlowModel(db).aggregate<Totals>([match, { $group: { _id: null, total, ...(cycle && {
            opening: sumIf(oldFlow), principal: sumIf(oldFlow, { $or: [deposit, debit] }, { $not: [income] }), income: sumIf(oldFlow, income),
        }) } }]),
    ]);
    // Standalone MongoDB has no multi-collection transactions. A crashed
    // write stays quarantined until the same export is successfully replayed.
    const [statement, blocked, shorts, invalidTrade] = await Promise.all([
        ledgerStatementModel(db).findOne({ userId, account, asOf: { $lte: today } }).sort({ asOf: -1, createdAt: -1 }).lean(),
        ledgerImportModel(db).exists({ userId, account, state: { $in: ['pending', 'failed'] } }),
        fillModel(db).aggregate([match,
            // A later purchase cannot supply the missing opening lot of an earlier sale.
            { $group: { _id: { symbol: '$symbol', date: '$effectiveDate', time: { $ifNull: ['$executionTime', ''] } }, change: { $sum: '$qty' } } },
            { $setWindowFields: { partitionBy: '$_id.symbol', sortBy: { '_id.date': 1, '_id.time': 1 },
                output: { qty: { $sum: '$change', window: { documents: ['unbounded', 'current'] } } } } },
            { $match: { qty: { $lt: -1e-8 } } }, { $limit: 1 }]),
        // A legacy Flex import may have silently converted an absent debit to zero.
        fillModel(db).exists({ ...match.$match, source: 'ibkr_flex', $or: [
            { action: 'BUY', amountCents: { $gte: 0 } },
            { action: /^TRANSFER\b/i, qty: { $gt: 0 }, price: { $not: { $gt: 0 } } },
        ] }),
    ]);
    if (blocked || shorts.length || invalidTrade) throw new Error('Unverified ledger');
    if (statement) {
        const scope = { userId, account, effectiveDate: { $lte: statement.asOf } };
        const proj = { _id: 0, effectiveDate: 1, postedDate: 1, amountCents: 1, sourceRef: 1 };
        const [trades, movements, settlement] = await Promise.all([
            fillModel(db).find(scope, { ...proj, symbol: 1, qty: 1 }).lean(),
            cashFlowModel(db).find(scope, proj).lean(),
            settlementEvidence(db, userId, account, statement),
        ]);
        const check = reconcileAt([
            ...trades.map(t => ({ ...t, kind: 'fill' as const })),
            ...movements.map(t => ({ ...t, kind: 'cash_flow' as const })),
        ], { asOf: statement.asOf, cashCents: statement.cashCents, source: statement.source,
            positionsComplete: statement.positionsComplete, ...settlement,
            positions: Object.fromEntries(statement.positions.map(p => [p.symbol, p.qty])) });
        if (!check.ok || check.cash.diff !== 0) return { cash: null, unreconciled: true };
    }
    // C-02: a Schwab fill after the latest statement whose qty × price
    // contradicts its net amount leaves two candidate balances (the net
    // debit vs qty × price) and nothing can say which field is wrong.
    // Pause ordering on it; never overwrite the net with qty × price.
    // Re-uploading an older statement does not cover it. A statement dated
    // on/after the fill that reconciles as booked (above) releases it.
    // Fills the statement already covers, and accounts with no statement
    // baseline, keep the old warning-only behaviour. IBKR Flex is excluded:
    // its net cash can carry taxes beyond qty × price.
    if (statement) {
        const unchecked = await fillModel(db).find({ userId, account, source: 'schwab_csv',
            effectiveDate: { $gt: statement.asOf, $lte: today } },
            { qty: 1, price: 1, feesCents: 1, amountCents: 1, _id: 0 }).lean();
        if (unchecked.some(f => contradictoryFill(f))) return { cash: null, unreconciled: true, contradictoryFill: true };
    }
    await checkLedgerVersion(db, userId, account, version);
    const sum = (k: keyof Totals) => (flows?.[k] ?? 0) + (fills?.[k] ?? 0);
    // A matched zero statement is evidence of zero cash, even before the first ledger entry.
    const cash = fills || flows || statement ? sum('total') : null;
    if (cash !== null && !Number.isSafeInteger(cash)) throw new Error('Invalid cash balance');
    if (!cycle) return { cash };
    const balance = Math.max(0, sum('opening'));
    const principal = Math.min(balance, Math.max(0, sum('principal')));
    const dividends = Math.min(balance - principal, Math.max(0, sum('income')));
    if (![balance, principal, dividends].every(Number.isSafeInteger)) throw new Error('Invalid opening balance');
    return { cash, opening: { start: cycle.start, principal, dividends, other: balance - principal - dividends } };
}
