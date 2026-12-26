// Synthetic examples. Values are cents unless the API takes decimal text or prices in dollars.
import { expect, it } from 'vitest';
import { orderBudget, type BudgetLedger } from '@/lib/order-budget';
import { orderFor, ladderFor } from '@/lib/order-calc';
import { buyDates } from '@/lib/nyse-calendar';
import { dividendCashCredit } from '@/lib/ledger/reinvestment';
import { parseFlexXml } from '@/lib/ibkr/parse';
import { valueLedger, type ValueEntry } from '@/lib/ledger/value';
import { stockStatus, boughtCount, investedCost } from '@/lib/stock-plan';
import { marketClock } from '@/lib/chart/live';
import { assessFreshness, lastCompleteSession } from '@/lib/market/freshness';
import { lastCompleteIndex, referenceFromBars } from '@/lib/market/reference';
import { countEtf } from '@/lib/overview/orders';
import { moneyProblem } from '@/components/calculator/Calculator';
import { sanitizeOrderSettings } from '@/lib/order-settings';
import { DEFAULT_POLICY } from '@/lib/policy';
import type { OrderGuide } from '@/lib/actions/order-settings.actions';
const dates = buyDates(2026, 12), key = '2026-12';
const cycle = { key, year: 2026, month: 12, dates, next: dates[0] };
const base = { cycle, monthly: () => 10000, override: () => null, cap: 1005, closed: new Set<string>(), choices: {}, funding: [], ladder: false };
const ledger: BudgetLedger = { cashCents: 10000, importState: { state: 'ok', days: 0 }, activity: { asOf: dates[0], from: '2026-11-01', buys: [], placed: [] } };
const cashFlow = (amountCents: number, type: string, action: string) => ({ date: dates[0], amount: dividendCashCredit({ type, symbol: type === 'deposit' ? '' : 'AAA', amountCents, action }) });
const dividend = cashFlow(2000, 'distribution', 'Cash Dividend');
it('C3 paid DRIP releases the dividend reserve without counting a planned purchase', () => {
    const b = orderBudget({ ...base, ledger: { ...ledger, reinvestmentMode: 'drip', activity: { ...ledger.activity!, dividendCredits: [dividend], reinvestments: [{ date: dates[0], spent: 2000 }] } } });
    expect(b).toMatchObject({ available: 10000, spent: 0, dividendReserve: 0, done: false });
});
it('C4 a matching withholding tax reduces an unpaid DRIP reserve', () => {
    const b = orderBudget({ ...base, ledger: { ...ledger, cashCents: 11800, reinvestmentMode: 'drip', activity: { ...ledger.activity!, dividendCredits: [dividend, cashFlow(-200, 'other', 'NRA Tax Adj')] } } });
    expect(b).toMatchObject({ available: 10000, dividendReserve: 1800 });
});
it('R1 an unrelated withdrawal should not release a pending broker DRIP reserve', () => {
    const b = orderBudget({ ...base, ledger: { ...ledger, reinvestmentMode: 'drip', activity: { ...ledger.activity!, dividendCredits: [dividend, cashFlow(-2000, 'deposit', 'Withdrawal')] } } });
    expect(b).toMatchObject({ available: 8000, dividendReserve: 2000 });
});
it('R1 an unrelated withdrawal should not release the prior-cycle DRIP reserve either', () => {
    const b = orderBudget({ ...base, ledger: { ...ledger, reinvestmentMode: 'drip', rolloverMode: 'principal', opening: { start: dates[0], principal: 0, dividends: 2000, other: 0 }, activity: { ...ledger.activity!, dividendCredits: [cashFlow(-2000, 'deposit', 'Withdrawal')] } } });
    expect(b).toMatchObject({ available: 8000, priorDrip: 2000 });
});
const stock = { plan: { symbol: 'AAA', lossBudgetCents: 20000, totalBuys: 4, startWeek: '2026-12-14' }, today: '2026-12-16', hasReason: true, events: [] };
it('R2 no-cash transfer must not consume a weekly purchase', () => {
    const xml = '<FlexQueryResponse><FlexStatements><FlexStatement accountId="SIM" toDate="20261215"><Transfers><Transfer transactionID="X" symbol="AAA" date="20261215" reportDate="20261215" type="FOP" direction="IN" assetCategory="STK" quantity="1" currency="USD"/></Transfers></FlexStatement></FlexStatements></FlexQueryResponse>';
    const parsed = parseFlexXml(xml);
    if (!parsed.ok || parsed.rows[0]?.kind !== 'fill')
        throw Error('fixture');
    const row = parsed.rows[0];
    const status = stockStatus({ ...stock, fills: [{ date: row.effectiveDate, qty: row.qty, amountCents: row.amountCents }] });
    expect(boughtCount(status)).toBe(0);
});
it('R3 four partial executions of one weekly order should not finish a four-week plan', () => {
    const fills = Array.from({ length: 4 }, () => ({ date: '2026-12-15', qty: 1, amountCents: -2500 }));
    const status = stockStatus({ ...stock, fills });
    expect(boughtCount(status)).toBe(1);
});
const fill = (symbol: string, qty: number, amountCents: number, date: string, action = qty > 0 ? 'BUY' : 'SELL'): ValueEntry => ({ kind: 'fill', postedDate: date, effectiveDate: date, symbol, qty, amountCents, action });
it('R4 a 1-for-2 reverse split without cash should preserve cost and realized P&L', () => {
    const rows = [fill('AAA', 10, -10000, '2026-11-02'), fill('AAA', -5, 0, '2026-11-03', 'CA RS')];
    const v = valueLedger(rows, { AAA: 20 }).positions[0];
    const cost = investedCost(rows.map(e => ({ date: e.effectiveDate, qty: e.qty!, amountCents: e.amountCents })));
    expect([v.qty, v.costCents, v.realizedCents, v.unrealizedCents, cost]).toEqual([5, 10000, 0, 0, 10000]);
});
it('R5 a closed flat holding remains in the cumulative purchase denominator', () => {
    const v = valueLedger([fill('AAA', 1, -10000, '2026-11-02'), fill('AAA', -1, 10000, '2026-11-03'), fill('BBB', 1, -10000, '2026-11-04')], { BBB: 110 });
    expect(v.totals).toMatchObject({ boughtCents: 20000, totalReturnCents: 1000, totalReturnPct: 0.05 });
});
it('C5 50000 deterministic order scenarios with prices from two cents conserve cash', () => {
    for (let i = 0; i < 50000; i++) {
        const c = 1 + ((i * 67871) % 1073000), p = 2 + ((i * 4177) % 90000), mk = 0.003 + (i % 13) * 0.001;
        const mode = (['whole', 'frac', 'amt'] as const)[i % 3];
        const o = orderFor(c, p, mode, mk), l = ladderFor(c, p, mode, mk).legs;
        const sum = l.reduce((n, a) => n + (a.ok ? a.reserved : 0), 0);
        if ((o.ok && (o.L <= 0 || !Number.isSafeInteger(o.reserved) || o.reserved > c)) || !Number.isSafeInteger(sum) || sum > c || l.some(a => a.ok && a.L <= 0))
            throw Error('scenario ' + i);
    }
});
it.each(['whole', 'frac', 'amt'] as const)('R6 ladder must not yield a zero limit or invalid quantity in %s mode', mode => {
    const l = ladderFor(1000, 1, mode, 0.005).legs;
    expect(l.every(o => !o.ok || (o.L >= 1 && Number.isSafeInteger(o.reserved) && o.reserved > 0))).toBe(true);
});
it('C6 at the end of an ordinary trading day all reference dates agree', () => {
    const now = new Date('2026-12-23T22:00:00Z');
    expect(marketClock(now).phase).toBe('post');
    expect(lastCompleteSession(now)).toBe('2026-12-23');
    expect(lastCompleteIndex([{ date: '2026-12-23' }], now)).toBe(0);
});
it('R7 a supplied half-day bar can be used 60 minutes after the chart session ends', () => {
    const now = new Date('2026-12-24T19:00:00Z');
    const clock = marketClock(now), session = lastCompleteSession(now), i = lastCompleteIndex([{ date: '2026-12-23' }, { date: '2026-12-24' }], now);
    expect([clock.phase, clock.close, session, i]).toEqual(['post', 780, '2026-12-24', 1]);
});
it('R8 freshness should describe the selected close, even with a later incomplete bar', () => {
    const now = new Date('2026-12-23T17:00:00Z');
    const bars = [{ date: '2026-12-17', open: 10, close: 10 }, { date: '2026-12-23', open: 11, close: 11 }];
    const ref = referenceFromBars('AAA', bars, assessFreshness('2026-12-23', now), now);
    const measured = assessFreshness('2026-12-17', now);
    expect(!ref || ref.freshness.stale === measured.stale).toBe(true);
});
it('R9 a saved monthly amount accepted on the plan should give the same executable count on Overview', () => {
    const s = sanitizeOrderSettings({ month: { [key]: '100.' }, manual: { QQQI: '10' } });
    const month = s.month[key];
    const amount = orderBudget({ ...base, ledger, monthly: () => Math.round(Number(month) * 100) }).amount;
    const possible = orderFor(amount, 1000, DEFAULT_POLICY.shares, .005).ok;
    const count = countEtf(cycle, s, DEFAULT_POLICY, [], {}, 'QQQI', null, ledger as OrderGuide);
    if (!moneyProblem(month) && possible)
        expect(count).toBeGreaterThan(0);
});
it('C7 10000 synthetic rollover allocations do not exceed principal or cash after reserve', () => {
    for (let i = 0; i < 10000; i++) {
        const cash = (i * 3733) % 199999, reserve = (i * 919) % 15721, principal = (i * 2311) % 32000;
        const b = orderBudget({ ...base, ledger: { ...ledger, cashCents: cash, rolloverMode: 'principal', cashReserveCents: reserve, opening: { principal, other: 0, dividends: 0, start: dates[0] } } });
        const pool = Object.values(b.plan).reduce((n, buy) => n + buy.amount, 0);
        if (pool !== Math.max(0, Math.min(10000 + principal, cash - reserve)) || b.amount > pool)
            throw Error('scenario ' + i);
    }
}, 20000);
it('R10 an older quote should not replace a later stored closing price', async () => {
    const { enrichRows } = await import('@/components/watchlist/WatchlistTable');
    const rows = enrichRows([{ symbol: 'AAA', name: 'Example', price: 110, quoteTime: 0, change: 0, changePercent: 0, closeDate: '2026-12-23', currency: 'USD' }], [{ symbol: 'AAA', price: 95, quoteTime: Date.parse('2026-12-22T20:00:00Z') / 1000 }]);
    expect(rows[0].price).toBe(110);
});
it('R11 adding a buy-day bar cannot make a missing previous close valid for a shadow prediction', async () => {
    const { predictWeek } = await import('@/lib/shadow/simulate');
    const bar = (date: string) => ({ date, open: 100, close: 100, low: 98 });
    const d = '2026-12-21';
    const before = predictWeek([bar('2026-12-17')], d);
    const after = predictWeek([bar('2026-12-17'), bar(d)], d);
    expect(before).toBeNull();
    expect(after).toBeNull();
});
it('C8 scheduled dates over 120 months are unique trading days within their cycles under 3 funding scenarios', async () => {
    const { cycleStart, cycleEnd, isTradingDay } = await import('@/lib/nyse-calendar');
    for (const day of [1, 8, 28]) {
        const funding = [{ from: '2026-01', day }], seen = new Set<string>();
        for (let t = 0; t < 120; t++) {
            const y = 2027 + Math.floor(t / 12), m = t % 12 + 1;
            const start = cycleStart(y, m, undefined, funding), end = cycleEnd(y, m, undefined, funding);
            const ds = buyDates(y, m, undefined, funding);
            if (ds[0] !== start || ds.some(d => !isTradingDay(d) || d < start || d >= end || seen.has(d)))
                throw Error(JSON.stringify({ day, start, end, ds }));
            for (const d of ds)
                seen.add(d);
        }
    }
}, 20000);
it('R12 moving the funding day from 28 to 1 should not schedule the same buy twice in adjacent cycles', async () => {
    const { withFundingChange } = await import('@/lib/nyse-calendar');
    const old = [{ from: '2027-01', day: 28 }];
    const { schedule, from } = withFundingChange(old, 1, '2031-02-03');
    expect(from).toBe('2031-02');
    const feb = buyDates(2031, 2, undefined, schedule), mar = buyDates(2031, 3, undefined, schedule);
    expect(feb.filter(date => mar.includes(date))).toEqual([]);
});
it('C9 ledger cash, confirmed budget and opt-in principal rollover stay distinct', () => {
    const data = { ...base, cycle: { ...cycle, next: dates[3] }, monthly: () => 100000 };
    const l: BudgetLedger = { ...ledger, cashCents: 27500, opening: { start: dates[0], principal: 2500, dividends: 0, other: 0 },
        activity: { ...ledger.activity!, asOf: dates[3], buys: dates.slice(0, 3).map(date => ({ date, symbol: 'AAA', spent: 25000 })) } };
    expect(orderBudget({ ...data, ledger: l })).toMatchObject({ available: 25000, remaining: 2, amount: 12500 });
    expect(orderBudget({ ...data, ledger: { ...l, rolloverMode: 'principal' } })).toMatchObject({ available: 27500, remaining: 2, amount: 13750 });
});
it('C10 missing or stale imports and a depleted reserved balance cannot create a valid rollover order', () => {
    for (const state of ['never', 'stale', 'ok'] as const) {
        const l: BudgetLedger = { ...ledger, cashCents: 10000, opening: { start: dates[0], principal: 0, dividends: 0, other: 0 }, rolloverMode: 'all',
            importState: { state, days: state === 'stale' ? 60 : null }, cashReserveCents: state === 'ok' ? 10000 : 0 };
        expect(orderBudget({ ...base, ledger: l, verified: true }).amount).toBe(0);
    }
});
