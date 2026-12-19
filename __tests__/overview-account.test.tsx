import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { expect, it, vi } from 'vitest';
import zh from '@/messages/zh.json';
import Account from '@/components/overview/Account';
import { valueLedger, type ValueEntry } from '@/lib/ledger/value';
import { accountHistory } from '@/lib/overview/account-history';
import { holdingCards } from '@/lib/overview/holdings';
import { buildSeries } from '@/lib/chart/series';
import type { DailyBar } from '@/lib/market/daily-bars';

vi.mock('@/lib/market/is-fund', () => ({ isFund: async (s: string) => s === 'ETF' }));
vi.mock('@/lib/chart/store', () => ({
    readWatchData: async (_id: string, _symbol: string, snapshot: { bars: DailyBar[]; withholding: number }) =>
        buildSeries(snapshot.bars, snapshot.withholding),
}));

const day = '2026-12-14';
const next = '2026-12-15';
const entries: ValueEntry[] = [
    { kind: 'cash_flow', type: 'deposit', effectiveDate: day, postedDate: day, amountCents: 20000, action: 'Deposit' },
    { kind: 'fill', action: 'Buy', symbol: 'ETF', effectiveDate: day, postedDate: day, qty: 1, amountCents: -10000 },
    { kind: 'cash_flow', action: 'Distribution', symbol: 'ETF', effectiveDate: next, postedDate: next, type: 'distribution', amountCents: 500 },
    { kind: 'cash_flow', action: 'NRA Tax Adj', symbol: 'ETF', effectiveDate: next, postedDate: next, type: 'other', amountCents: -150 },
];
function render(price: number | null, empty = false) {
    const rows = price ? [{ date: day, close: 100 }, { date: next, close: price }] : [];
    return renderToStaticMarkup(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">
        <Account names={['ETF pool']} totals={empty ? null : valueLedger(entries, { ETF: price }).totals}
            points={accountHistory([entries], { ETF: rows }, next)} />
    </NextIntlClientProvider>);
}

it('shows net distributions once, handles a loss and reports gross gain separately', () => {
    const html = render(96);
    for (const amount of ['$199.50', '-$0.50', '+$3.50', '+$1.00', '-0.50%']) expect(html).toContain(amount);
    expect(html).not.toMatch(/NaN|Infinity/);
    expect(render(100)).toContain('+$3.50');
});
it('does not fabricate a chart or a zero balance without prices or records', () => {
    expect(render(null)).toContain(zh.Dashboard.totalReturnNoPrice);
    expect(render(null, true)).toContain(zh.Dashboard.totalReturnEmpty);
    expect(render(null) + render(null, true)).not.toContain('<svg');
});
it('orders funds before stocks, preserves a missing quote and applies the profile withholding', async () => {
    const bars = [day, next].map(date => ({ date, open: 100, high: 100, low: 100, close: 100, divCash: date === day ? 0 : 5,
        splitFactor: 1, adjClose: 100, source: 'tiingo' as const, fetchedAt: day }));
    const values = new Map([['STK', 80000], ['ETF', 10000], ['FUND', 15000]]);
    const target = [{ symbol: 'FUND', valueCents: 15000, targetWeight: .4, currentWeight: .6, gap: -.2 }];
    const cards = await holdingCards('demo', entries, values, target, { ETF: bars }, .2);
    expect(cards.map(c => c.symbol)).toEqual(['FUND', 'ETF', 'STK']);
    expect(cards[0].target).toBe(.4);
    expect(cards[1].series.held?.gain).toBeCloseTo(.04);
    expect(cards[2].target).toBeNull();
    expect(cards[2].series.held).toBeNull();
    const missing = await holdingCards('demo', entries, new Map([['ETF', null]]), [], {}, .3);
    expect(missing[0].weight).toBeNull();
});
