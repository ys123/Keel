import { describe, expect, it } from 'vitest';
import { allocationForPositions, DEFAULT_POLICY, defaultSymbol, underweightHint } from '@/lib/policy';
import { stockStatus, type StockStatus } from '@/lib/stock-plan';
import { fundStockOrders } from '@/lib/stock-funding';

const card = (symbol: string, buyDate = '2026-12-14', amountCents = 10000) => ({
    symbol, status: { kind: 'order', amountCents, buyDate, index: 1, count: 4, capCents: 40000, investedCents: 0 } as StockStatus,
});

describe('stock plans share one portfolio', () => {
    it('blocks an unaffordable week as a group, independent of symbol and date order', () => {
        const a = card('AAA'), b = card('BBB', '2026-12-16');
        for (const cards of [[a, b], [b, a]]) {
            const checked = fundStockOrders(cards, 21000, 6000);
            for (const c of checked) expect(c.funding).toMatchObject({ blocked: 'short', required: 20000, available: 15000 });
            expect(fundStockOrders(cards, 21000, 1000).every(c => c.funding?.blocked === null)).toBe(true);
        }
    });
    it('earlier weeks use the shared pool first, skipping non-orders', () => {
        const later = card('BBB', '2026-12-21');
        const [b, done, a] = fundStockOrders([later, { symbol: 'CCC', status: { kind: 'done', count: 4 } }, card('AAA')], 15000, 0);
        expect(a.funding?.blocked).toBeNull();
        expect(b.funding?.blocked).toBe('short');
        expect(done.funding).toBeUndefined();
    });
    it('fails closed on unknown or unsafe values, negative cash and malformed reserves', () => {
        for (const cash of [null, NaN, Infinity, 20000.5, -100, 0]) {
            expect(fundStockOrders([card('AAA')], cash, 0)[0].funding?.blocked).toBeTruthy();
        }
        expect(fundStockOrders([card('AAA')], 20000, -1)[0].funding?.blocked).toBe('unknown');
    });
    it('does not advance or spend the cost cap on future fills', () => {
        const plan = { symbol: 'AAA', startWeek: '2026-12-14', totalBuys: 4, lossBudgetCents: 20000 };
        expect(stockStatus({ plan, today: '2026-12-16', hasReason: true, events: [],
            fills: [{ date: '2026-12-18', qty: 1, amountCents: -40000 }] }))
            .toMatchObject({ kind: 'order', index: 1, investedCents: 0, amountCents: 10000 });
    });
});

describe('ETF weights require prices only for held targets', () => {
    const targets = ['AAA', 'BBB'].map(symbol => ({ symbol, weight: 5000 }));
    const policy = { ...DEFAULT_POLICY, symbol: 'AAA', etfTargets: targets };
    const a = { symbol: 'AAA', qty: 1, marketValueCents: 10000 };
    const b = { symbol: 'BBB', qty: 1, marketValueCents: null };
    it('does not invent a zero weight or recommend a missing quote', () => {
        const result = allocationForPositions(targets, [a, b]);
        expect(result).toEqual({ missing: ['BBB'], rows: [] });
        expect(underweightHint(policy, result.rows)).toBeNull();
        expect(defaultSymbol(policy, allocationForPositions(targets, [a, { ...b, marketValueCents: 15000 }]).rows)).toBe('AAA');
    });
    it('keeps zero holdings and unrelated missing prices distinct', () => {
        const r = allocationForPositions(targets, [a, { ...b, qty: 0 }, { ...b, symbol: 'CCC' }]);
        expect(r.missing).toEqual([]);
        expect(defaultSymbol(policy, r.rows)).toBe('BBB');
        expect(underweightHint(policy, r.rows)?.currentWeight).toBe(0);
    });
});
