import { expect, it } from 'vitest';
import { accountHistory, cachedHistory } from '@/lib/overview/account-history';
import { valueLedger, type ValueEntry } from '@/lib/ledger/value';

const day = '2026-01-02';
const buy: ValueEntry = { kind: 'fill', symbol: 'ABC', action: 'Buy', qty: 2, amountCents: -2000, effectiveDate: day, postedDate: day };
const dist: ValueEntry = { ...buy, kind: 'cash_flow', qty: undefined, type: 'distribution', amountCents: 100, action: 'Dividend' };
const bars = { ABC: [{ date: day, close: 11 }] };

it('B313 values sales, actual withholding and a backdated correction at the carried close', () => {
    const entries = [buy, dist, { ...dist, action: 'NRA Tax Adj', type: 'other', amountCents: -30 },
        { ...buy, effectiveDate: '2026-01-05', qty: -1, amountCents: 1200 },
        { ...dist, effectiveDate: '2026-01-08', amountCents: -10 }];
    const point = cachedHistory('a', [entries], bars, '2026-01-09').at(-1)!;
    expect(point.gainCents).toBe(valueLedger(entries, { ABC: 11 }).totals.totalReturnCents);
    expect(point).toMatchObject({ distNetCents: 60, gainCents: 360, gaps: ['ABC'] });
    expect(cachedHistory('a', [entries.slice(0, -1)], bars, point.date).at(-1)?.gainCents).toBe(370);
});
it('B314 bounds weekly history, preserves endpoints and never looks ahead', () => {
    const rows = accountHistory([[buy, { ...dist, effectiveDate: '2027-06-01' }]], { ABC: [{ date: '2026-01-05', close: 12 }] }, '2030-05-02');
    expect(rows.length).toBeLessThanOrEqual(120);
    expect(rows[0].gainCents).toBeNull();
    expect(rows.at(-1)?.distNetCents).toBe(100);
    expect(rows.every((p, i) => !i || p.distNetCents >= rows[i - 1].distNetCents)).toBe(true);
});
