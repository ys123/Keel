// Is the stored market data current? The last complete session is the most recent NYSE trading day whose close
// (including short sessions) is at least 30 minutes past, the time Tiingo's end-of-day row is usually final. Data one session
// behind is still usable (Tiingo publishes late some evenings); more than one session behind is stale, and the order
// card then shows no limit or quantity (acceptance A3). Pure, so tests and the browser can use it.

import { sessionClose } from '@/lib/chart/intraday';
import { addDays, isTradingDay, nowInNewYork } from '@/lib/nyse-calendar';

export const EOD_READY_MINUTES = 16 * 60 + 30;
export const MAX_SESSIONS_BEHIND = 1;

export function lastCompleteSession(now = new Date()): string {
    const ny = nowInNewYork(now);
    let day = ny.date;
    if (!(isTradingDay(day) && ny.minutes >= sessionClose(day) + 30)) day = addDays(day, -1);
    while (!isTradingDay(day)) day = addDays(day, -1);
    return day;
}

// Trading days after `from` up to and including `to` (0 when from >= to).
export function sessionsBetween(from: string, to: string): number {
    let n = 0;
    for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) if (isTradingDay(d)) n++;
    return n;
}

export type Freshness = {
    lastDate: string | null;   // newest stored bar
    expected: string;          // last complete session
    behind: number | null;     // sessions missing; null with no data at all
    stale: boolean;
};

export function assessFreshness(lastDate: string | null, now = new Date()): Freshness {
    const expected = lastCompleteSession(now);
    const behind = lastDate === null ? null : sessionsBetween(lastDate, expected);
    return { lastDate, expected, behind, stale: behind === null || behind > MAX_SESSIONS_BEHIND };
}
