import 'server-only';
import { connectToDatabase } from '@/database/mongoose';
import { orderCycle } from '@/lib/boundary';
import { readBoundaryChoices } from '@/lib/boundary-store';
import { parseCents } from '@/lib/ledger/money';
import { ledgerVersion, checkLedgerVersion } from '@/lib/ledger/revision';
import { orderBudget } from '@/lib/order-budget';
import { cardGate } from '@/lib/order-guard';
import { readPolicyVersions } from '@/lib/policy-store';
import { policyAt, settingsInForce } from '@/lib/policy';
import { portfolioByRole } from '@/lib/portfolio';
import { nowInNewYork } from '@/lib/nyse-calendar';
import type { PlanSchedule } from '@/lib/plan-dates';
import { executablePair, settlePair, type PaperPair, type PairResult } from './executable';
import { type Prediction, type SimBar, weekStartOf } from './simulate';
import { evaluateGate } from './gates';
import { SHADOW_TESTS } from './signals';

export const CUTOFF = 8 * 60;
type Trial = {
    _id: {userId:string; account:string; policy:number; signal:string; symbol:string; week:string};
    createdAt: Date; date: string; engine: number; pair: PaperPair; result?: PairResult; settledAt?: Date;
    revision: number; price: number; markup: number;
};
export type Forecast = { plan: Prediction; split: number; dividend: number };
export async function accountTrial(userId: string, signal: string, symbol: string, schedule: PlanSchedule,
    bars: SimBar[], forecast?: Forecast) {
    const db = await connectToDatabase();
    const [portfolio,versions] = await Promise.all([portfolioByRole(userId,'etf'),readPolicyVersions(userId)]);
    if (!portfolio) return null;
    const policy = policyAt(versions,new Date()).current;
    const rules = settingsInForce(policy);
    const scope = {userId,account:portfolio.id,policy:policy?.version ?? 0,signal,symbol};
    const query = {'_id.userId':userId,'_id.account':scope.account,'_id.policy':scope.policy,'_id.signal':signal,'_id.symbol':symbol,engine:1};
    const table = db.connection.db!.collection<Trial>('shadow_account_trials');
    const now = nowInNewYork();
    const key = { ...scope,week:weekStartOf(now.date) };
    if (forecast?.plan.referenceCents && now.minutes === CUTOFF &&
        rules.etfTargets.some(t => t.symbol === symbol && t.weight > 0) && !await table.findOne({_id:key})) {
        const { getOrderGuide, getOrderSettings } = await import('@/lib/actions/order-settings.actions');
        const revision = await ledgerVersion(db,userId,scope.account);
        const [guide,settings,choices] = await Promise.all([getOrderGuide(symbol),getOrderSettings(),readBoundaryChoices(userId)]);
        const cycle = orderCycle(now.date,schedule.closed,schedule.funding,choices);
        if (settings && !settings.manual[symbol] && settings.sym === symbol && !guide.failed && guide.account === portfolio.id &&
            guide.next === now.date && cycle?.next === now.date && guide.cashCents !== null && guide.importState.state === 'ok') {
            const budget = orderBudget({cycle,...schedule,choices,ledger:guide,ladder:rules.orderType === 'ladder',
                monthly:k => parseCents(settings.month[k]) ?? 0, override:d => settings.over[d] ? parseCents(settings.over[d]) : null,
                verified:false,cap:forecast.plan.predictedLimit});
            const price = forecast.plan.referenceCents;
            const markup = forecast.plan.predictedLadder[0].offset;
            const pair = budget.amount && executablePair(budget.amount,price,rules.shares,markup,forecast,schedule.closed);
            if (pair && !cardGate({importState:guide.importState,cashCents:guide.cashCents,reservedCents:pair.amount})) {
                await checkLedgerVersion(db,userId,scope.account,revision);
                const at = new Date();
                if (nowInNewYork(at).minutes === CUTOFF && nowInNewYork(at).date === now.date) {
                    await table.updateOne({_id:key},{$setOnInsert:{createdAt:at,date:now.date,engine:1,pair,price,markup,revision}},{upsert:true});
                }
            }
        }
    }
    const trials = await table.find(query).sort({date:1}).toArray();
    for (const row of trials) {
        if (row.result) continue;
        const result = settlePair(bars,row.date,row.pair);
        if (!result) continue;
        const stored = await table.findOneAndUpdate({_id:row._id,result:{$exists:false}},
            {$set:{result,settledAt:new Date()}},{returnDocument:'after'});
        row.result = stored?.result;
    }
    const samples = trials.flatMap(row => row.result ? [row.result] : []);
    const gate = evaluateGate(samples.map(r => r.edge),SHADOW_TESTS);
    const newest = trials.at(-1);
    return { gate,pending:trials.length - samples.length, current:newest?.date === now.date ? newest.pair : null,
        orderMisses:samples.filter(r=>r.rule.unfilled).length, ladderMisses:samples.filter(r=>r.shadow.unfilled).length };
}
