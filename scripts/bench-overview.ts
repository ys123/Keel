// node --import tsx scripts/bench-overview.ts. Synthetic transactions only, no DB or provider.
import { accountHistory, cachedHistory } from '../lib/overview/account-history';
import { valueLedger, type ValueEntry } from '../lib/ledger/value';
import { addDays, isTradingDay } from '../lib/nyse-calendar';
import assert from 'node:assert/strict';

const dates = Array.from({ length: 3652 }, (_, i) => addDays('2016-01-01', i)).filter(d => isTradingDay(d));
const today = dates.at(-1)!;
const bars = Object.fromEntries(Array.from({ length: 30 }, (_, i) =>
    ['S' + i, dates.map((date, j) => ({ date, close: 100 + (i + j) % 10 }))]));
const prices = Object.fromEntries(Object.entries(bars).map(([s, rows]) => [s, rows.at(-1)!.close]));
function measure(run: () => unknown) {
    const times = [];
    for (let i = 0; i < 22; i++) {
        const t = performance.now();
        run();
        if (i >= 2) times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    return { medianMs: +((times[9] + times[10]) / 2).toFixed(2), p95Ms: +times[18].toFixed(2) };
}
for (const size of [500, 10000]) {
    const entries: ValueEntry[] = Array.from({ length: size }, (_, i) => {
        const date = dates[Math.floor(i * dates.length / size)];
        return { kind: 'fill', postedDate: date, effectiveDate: date, action: 'Buy', qty: 1, amountCents: -10000, symbol: 'S' + (i % 30) };
    }).reverse() as ValueEntry[];
    const replay = () => accountHistory([entries], bars, today);
    const hit = () => cachedHistory('demo', [entries], bars, today);
    const points = replay();
    assert.deepEqual(points, hit());
    assert.equal(points.at(-1)?.gainCents, valueLedger(entries, prices).totals.totalReturnCents);
    console.log({ size, sessions: dates.length, points: points.length, replay: measure(replay), cached: measure(hit) });
}
