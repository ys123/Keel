import { createHash } from 'node:crypto';
import { weekKey } from '@/lib/chart/series';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import { sumTotals, valueLedger, type ValueEntry } from '@/lib/ledger/value';

type Prices = Record<string, readonly { date: string; close: number }[]>;
type Accounts = readonly (readonly ValueEntry[])[];
export type AccountPoint = {
    date: string; gainCents: number | null; distNetCents: number; investedCents: number; gaps: string[];
};

// Keep both endpoints even for a long history. Sample the last trading day, not the
// last available quote (a missing Friday should carry Thursday and flag a gap).
export function accountHistory(accounts: Accounts, bars: Prices, today: string): AccountPoint[] {
    const first = accounts.flat().map(e => e.effectiveDate).sort()[0];
    if (!first || first > today) return [];
    const weeks = new Map<string, string>();
    for (let d = first; d <= today; d = addDays(d, 1)) {
        if (isTradingDay(d)) weeks.set(weekKey(d), d);
    }
    const days = [...new Set([first, ...weeks.values(), today])];
    const dates = days.length <= 110 ? days : Array.from({ length: 110 }, (_, i) => days[Math.round(i * (days.length - 1) / 109)]);
    const indices = new Map<string, number>();
    const prices: Record<string, number> = {};
    return dates.map(date => {
        for (const [symbol, rows] of Object.entries(bars)) {
            let i = indices.get(symbol) ?? 0;
            while (i < rows.length && rows[i].date <= date) prices[symbol] = rows[i++].close;
            indices.set(symbol, i);
        }
        // Separate cost bases. Never let a sale in one portfolio consume another's shares.
        const values = accounts.map(entries => valueLedger(entries.filter(e => e.effectiveDate <= date), prices));
        const t = sumTotals(values.map(v => v.totals));
        const gaps = new Set<string>();
        for (const { positions } of values) for (const { qty, symbol } of positions) {
            if (qty && bars[symbol]?.[(indices.get(symbol) ?? 0) - 1]?.date !== date) gaps.add(symbol);
        }
        return { date, gainCents: t.totalReturnCents, distNetCents: t.distributionsNetCents, investedCents: values.reduce((sum, v) => sum + v.depositsCents, 0), gaps: [...gaps] };
    });
}

// One bounded entry per user. Include content so backdated edits and corrected closes invalidate too.
const cache = new Map<string, { key: string; points: AccountPoint[] }>();
export function cachedHistory(userId: string, accounts: Accounts, bars: Prices, today: string) {
    const hash = createHash('sha256').update(JSON.stringify([today, accounts]));
    for (const [symbol, rows] of Object.entries(bars)) hash.update(JSON.stringify([symbol, rows.map(b => [b.date, b.close])]));
    const key = hash.digest('hex');
    const hit = cache.get(userId);
    if (hit?.key === key) return hit.points;
    const points = accountHistory(accounts, bars, today);
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    cache.set(userId, { key, points });
    return points;
}
