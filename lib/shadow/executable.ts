// Paired paper portfolios, marked at the same Friday close, in cents.
// Cash stays cash. A missed order does not borrow from another leg or week.
import { orderFor, ladderFor, gapsFromBars, markupFromGaps, markupWindowOn, type ShareMode, type Order } from '@/lib/order-calc';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import { productCents } from '@/lib/ledger/money';
import { lastTradingDayOfWeek, predictWeek, SWEEP_MARKUP, type SimBar } from './simulate';

type Leg = { order: Order; budget: number; tif: 'Day' | 'GTC' };
export type PaperPair = {
    amount: number; fee: number; mode: ShareMode; rule: Leg[]; shadow: Leg[];
    split: number; dividend: number; closed: string[];
};
export function executablePair(amount: number, price: number, mode: ShareMode, markup: number,
    action: { split: number; dividend: number }, closed: ReadonlySet<string>, fee = 0): PaperPair | null {
    if (![amount,price,fee].every(Number.isSafeInteger) || amount <= 0 || price <= 0 || fee < 0 ||
        !Number.isFinite(markup) || !Number.isFinite(action.split) || action.split <= 0 ||
        !Number.isFinite(action.dividend) || action.dividend < 0) return null;
    const single = orderFor(amount,price,mode,markup);
    if (!single.ok || single.reserved + fee > amount) return null;
    const ladder = ladderFor(amount,price,mode,markup);
    const shadow: Leg[] = [];
    for (const leg of ladder.legs) {
        if (!leg.ok || leg.reserved + fee > leg.C) return null;
        shadow.push({order:leg,budget:leg.C,tif:leg.leg === 1 ? 'Day' : 'GTC'});
    }
    return { amount, mode, fee, closed:[...closed], split:action.split, dividend:action.dividend,
        rule:[{order:single,budget:amount,tif:'Day'}], shadow };
}

type Account = { cash: number; shares: number; fees: number; value: number; unfilled: number };
export type PairResult = { rule: Account; shadow: Account; edge: number };
export function settlePair(bars: SimBar[], date: string, pair: PaperPair): PairResult | null {
    const closed = new Set(pair.closed);
    const end = lastTradingDayOfWeek(date,closed);
    const start = bars.findIndex(b=>b.date === date);
    if (start < 1 || !isTradingDay(date,closed)) return null;
    const week: SimBar[] = [];
    for (let day = date; day <= end; day = addDays(day,1)) {
        if (!isTradingDay(day,closed)) continue;
        const bar = bars[start + week.length];
        if (!bar || bar.date !== day || ![bar.open,bar.close,bar.low,bar.splitFactor ?? 1].every(x=>Number.isFinite(x) && x>0)
            || !Number.isFinite(bar.divCash ?? 0) || (bar.divCash ?? 0) < 0) return null;
        week.push(bar);
    }
    // A later correction must not rewrite the original pre-open decision.
    if (!week.length || (week[0].splitFactor ?? 1) !== pair.split || (week[0].divCash ?? 0) !== pair.dividend) return null;
    const replay = (legs: Leg[]): Account | null => {
        let cash = pair.amount, shares = 0, fees = 0, unfilled = 0;
        for (const leg of legs) {
            let units = 1, qty = 0;
            for (let i = 0; i < week.length; i++) {
                const b = week[i];
                if (i) {
                    const split = b.splitFactor ?? 1;
                    units *= split;
                    qty *= split;
                    if (qty > 0) cash += productCents(qty, b.divCash ?? 0);
                }
                if (qty) continue;
                const sweep = leg.tif === 'GTC' && i === week.length - 1;
                let order = leg.order;
                let limit = Math.floor(order.L / units + 1e-9);
                let multiplier = units;
                if (sweep || (i > 0 && leg.tif === 'Day')) {
                    const p = predictWeek(bars,b.date,closed,{day:b.date,split:b.splitFactor ?? 1,dividend:b.divCash ?? 0});
                    if (!p?.referenceCents) return null;
                    const mk = sweep ? SWEEP_MARKUP : markupFromGaps(gapsFromBars(bars,start+i-1,markupWindowOn(b.date)));
                    const retry = orderFor(leg.budget,p.referenceCents,pair.mode,mk);
                    if (!retry.ok || retry.reserved + pair.fee > leg.budget) continue;
                    order = retry;
                    limit = order.L;
                    multiplier = 1;
                }
                if (b.open > limit / 100 && b.low > limit / 100) continue;
                const price = Math.min(b.open,limit / 100);
                if (!(price > 0)) return null;
                qty = order.mode === 'amt' ? order.amount / (price * 100)
                    : (order.mode === 'frac' ? order.qh / 100 : order.n) * multiplier;
                const cost = order.mode === 'amt' ? order.amount : productCents(qty,price);
                if (!Number.isSafeInteger(cost) || cost + pair.fee > leg.budget) return null;
                cash -= cost + pair.fee;
                fees += pair.fee;
            }
            shares += qty;
            if (!qty) unfilled++;
        }
        const value = cash + productCents(shares,week.at(-1)!.close);
        return cash >= 0 && Number.isSafeInteger(value) ? {cash,shares,fees,value,unfilled} : null;
    };
    const rule = replay(pair.rule), shadow = replay(pair.shadow);
    if (!rule || !shadow) return null;
    return { rule,shadow,edge:(shadow.value-rule.value)/pair.amount };
}
