'use server';

import { createHash } from 'node:crypto';
import { connectToDatabase } from '@/database/mongoose';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { revalidatePath } from 'next/cache';
import { visibleEntries } from '@/lib/ledger/visible';
import { ledgerVersion, ledgerWrite } from '@/lib/ledger/revision';
import { portfolioByRole } from '@/lib/portfolio';
import { execution, type Receipt } from '@/lib/review/execution';
import type { RecordedDecision } from '@/lib/order-decision';
import { marketDailyBarModel } from '@/database/models/market-daily-bar.model';
import { fillModel, ledgerStatementModel } from '@/database/models/ledger.model';
import { requireUserId } from '@/lib/better-auth/auth';
import { orderCycle } from '@/lib/boundary';
import { readBoundaryChoices } from '@/lib/boundary-store';
import { readPlanSchedule } from '@/lib/plan-schedule';
import { policyAt, settingsInForce } from '@/lib/policy';
import { readPolicyVersions } from '@/lib/policy-store';
import { getReference } from '@/lib/market/reference';
import { parseCents } from '@/lib/ledger/money';
import { checkLedgerVersion } from '@/lib/ledger/revision';
import { capOf, DEFAULT_MARKUP, ladderFor, orderFor, orderLine, type Order } from '@/lib/order-calc';
import { cardGate } from '@/lib/order-guard';
import { orderBudget } from '@/lib/order-budget';
import { SYMBOL_RE } from '@/lib/order-settings';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { getOrderGuide, getOrderSettings } from './order-settings.actions';
import type { DecisionLeg } from '@/lib/order-decision';

type Request = {
    account: string; date: string; symbol: string; reference: number; amount: number;
    version: number; verified: boolean; lines: string[];
};

// Recompute on the server. Neither prices nor legs nor an account ID supplied
// by a stale tab are sufficient authority to freeze an executable quote.
export async function captureDecision(input: Request): Promise<string | null> {
    const userId = await requireUserId();
    if (!input || typeof input.symbol !== 'string' || !SYMBOL_RE.test(input.symbol) ||
        !Number.isSafeInteger(input.version) || typeof input.verified !== 'boolean' ||
        !Array.isArray(input.lines) || !input.lines.length || input.lines.length > 3) return null;
    const { symbol, date } = input;
    const [settings, guide, versions, choices] = await Promise.all([
        getOrderSettings(), getOrderGuide(symbol), readPolicyVersions(userId), readBoundaryChoices(userId),
    ]);
    if (!settings || settings.sym !== symbol || guide.failed || !guide.account || guide.account !== input.account || guide.next !== date ||
        guide.ledgerVersion !== input.version || !guide.activity) return null;
    const account = guide.account;
    const db = await connectToDatabase();
    const [schedule, market, statement] = await Promise.all([
        readPlanSchedule(userId, settings), getReference(symbol).catch(() => null),
        ledgerStatementModel(db).findOne({ userId, account, asOf: { $lte: guide.activity.asOf } })
            .sort({ asOf: -1, createdAt: -1 }).lean(),
    ]);
    const at = new Date();
    const today = nowInNewYork(at).date;
    const cycle = orderCycle(today, schedule.closed, schedule.funding, choices);
    if (!cycle || cycle.next !== date || today !== guide.activity.asOf) return null;
    const policy = policyAt(versions, at).current;
    const rule = settingsInForce(policy);
    const manual = settings.manual[symbol];
    const reference = manual ? parseCents(manual) : market && !market.freshness.stale ? market.closeCents : 0;
    if (!reference || reference !== input.reference) return null;
    const markup = market?.markup ?? DEFAULT_MARKUP;
    const budget = orderBudget({
        cycle, ...schedule, choices, ledger: guide, verified: input.verified, ladder: rule.orderType === 'ladder',
        cap: capOf(reference, markup), monthly: k => parseCents(settings.month[k]) ?? 0,
        override: d => settings.over[d] ? parseCents(settings.over[d]) : null,
    });
    const amount = budget.amount;
    if ((budget.pending && !input.verified) || !amount || amount !== input.amount) return null;
    const ladder = rule.orderType === 'ladder' ? ladderFor(amount, reference, rule.shares, markup) : null;
    const orders = ladder ? ladder.legs : [orderFor(amount, reference, rule.shares, markup)];
    const legs: DecisionLeg[] = [];
    for (const o of orders) {
        if (!o.ok) return null;
        legs.push({ ...o as Order, tif: ladder && !ladder.fallback && 'leg' in o && o.leg !== 1 ? 'GTC' : 'Day' });
    }
    const reserved = legs.reduce((s, o) => s + o.reserved, 0);
    if (cardGate({ importState: guide.importState, cashCents: guide.cashCents, reservedCents: reserved }) ||
        legs.length !== input.lines.length || legs.some((o, i) => orderLine(symbol, o, o.tif) !== input.lines[i])) return null;
    const bar = market?.date ? await marketDailyBarModel(db).findOne({symbol,date:market.date},{close:1,fetchedAt:1}).lean() : null;
    const data = {
        rawClose: manual ? manual : bar?.close, fetchedAt: manual ? null : bar?.fetchedAt,
        actionStatus: manual ? 'manual' : market?.adjustmentUnknown || date !== today ? 'unknown' : 'known',
        engine: 1, currency: 'USD', account, symbol, date, cycle: cycle.key, ledgerVersion: input.version, policyVersion: policy?.version ?? 0,
        schedule: cycle.dates, settingsVersion: settings.revision, asOf: today, statementAsOf: statement?.asOf ?? null,
        source: manual ? 'manual' : market?.source, lastClose: market?.date, adjustment: market?.adjustment,
        adjustmentUnknown: market?.adjustmentUnknown, gaps: market?.gaps, window: market?.window, reference, markup,
        activity: guide.activity, cash: guide.cashCents, importedThrough: guide.lastImport, verified: input.verified, opening: guide.opening,
        monthly: parseCents(settings.month[cycle.key]), spent: budget.spent, carry: Math.min(budget.carry, reserved),
        credit: budget.dividendCredit, protected: budget.reserve + budget.dividendReserve + budget.priorDrip,
        held: budget.held, rollover: budget.rollover, available: budget.available, amount, legs, reserved,
        ladder: !!ladder && !ladder.fallback, mode: rule.shares, reinvestmentMode: guide.reinvestmentMode,
    };
    if ((await getOrderSettings())?.revision !== settings.revision) return null;
    const ref = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    const model = behaviorEventModel(db);
    const prior = await model.findOne({ userId, type: 'order_decision', date, 'data.account': account }).sort({ at: -1, _id: -1 }).lean();
    await checkLedgerVersion(db, userId, account, input.version);
    const key = { userId, type: 'order_decision' as const, ref };
    await model.updateOne(key, { $setOnInsert: { ...key, at, date, data: { ...data, previous: prior?.ref } } }, { upsert: true });
    await checkLedgerVersion(db, userId, account, input.version);
    return ref;
}

// A manual acknowledgement is evidence only. No broker call or change to
// cash, holdings, or pending reservations takes place in this action.
export async function acknowledgeExecution(ref: string, index: number, status: Receipt['status'], fillId?: string) {
    const userId = await requireUserId();
    if (typeof ref !== 'string' || !/^[0-9a-f]{64}$/.test(ref) || !Number.isInteger(index) || index < 0 || index > 2 ||
        !['accepted','cancelled','fill'].includes(status) ||
        (status === 'fill' && (typeof fillId !== 'string' || !/^[a-f0-9]{24}$/.test(fillId)))) return false;
    const account = (await portfolioByRole(userId, 'etf'))?.id;
    if (!account) return false;
    const db = await connectToDatabase();
    const events = behaviorEventModel(db);
    const card = await events.findOne({userId, type:'order_decision',ref,'data.account':account}).lean();
    const d = card?.data as RecordedDecision | undefined;
    const leg = d?.legs[index];
    if (!d || !leg || !await events.exists({userId,type:'order_placed',date:d.date,'data.account':account,'data.decisionRef':ref})) return false;
    const version = await ledgerVersion(db,userId,account);
    const previous = await events.find({userId,type:'order_receipt','data.account':account,'data.ref':ref,'data.leg':index}).lean();
    const earlier = previous.map(x => x.data as Receipt);
    const referenced = earlier.flatMap(r => r.fillId ? [r.fillId] : []);
    if (referenced.length && (await fillModel(db).countDocuments({
        $and:[await visibleEntries(userId)],userId,account,_id:{$in:referenced},symbol:d.symbol,reinvestment:{$ne:true},
    })) !== referenced.length) return false;
    const state = execution({...d,ref,placed:true},leg,index,earlier);
    if (state.status === 'unknown' || state.status === 'settled' || (status === 'accepted' && state.status !== 'placed')) return false;
    const data: Receipt = {ref, leg:index, status};
    if (status === 'fill') {
        // Visibility may contain its own _id exclusions after a broker correction.
        const fill = await fillModel(db).findOne({$and:[await visibleEntries(userId)], userId,account,_id:fillId,
            symbol:d.symbol,qty:{$gt:0},amountCents:{$lt:0},reinvestment:{$ne:true}}).lean();
        if (!fill || fill.effectiveDate < d.date || fill.effectiveDate > nowInNewYork().date ||
            (leg.tif === 'Day' && fill.effectiveDate !== d.date) || !(fill.price > 0 && fill.price <= leg.L / 100) ||
            Math.round((fill.qty + state.matched) * 1e6) > Math.round(state.requested * 1e6)) return false;
        Object.assign(data,{fillId,qty:fill.qty,price:fill.price,feesCents:fill.feesCents,executionTime:fill.executionTime,
            brokerOrderId:fill.brokerOrderId,tradeDate:fill.effectiveDate});
    }
    const key = {userId,type:'order_receipt' as const,ref:status === 'fill' ? 'fill:'+fillId : [ref,index,status].join(':')};
    try {
        const result = await ledgerWrite(db,userId,account,() => events.updateOne(key, {
            $setOnInsert:{...key,at:new Date(),date:d.date,data:{...data,account,source:'manual'}},
        },{upsert:true}),version);
        if (!result.upsertedCount) return false;
    } catch { return false; }
    revalidatePath('/performance');
    return true;
}
