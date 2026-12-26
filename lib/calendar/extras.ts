import { visibleEntries } from '@/lib/ledger/visible';
import 'server-only';
import { connectToDatabase } from '@/database/mongoose';
import { calendarEventModel } from '@/database/models/events-calendar.model';
import { fillModel } from '@/database/models/ledger.model';
import { marketDailyBarModel } from '@/database/models/market-daily-bar.model';
import { buyWeekEnd, type CalendarExtras } from '@/lib/calendar/month';
import { basketAt } from '@/lib/policy';
import { readPolicyVersions } from '@/lib/policy-store';
import type { EventType } from '@/lib/events/types';
import { cycleOfDate } from '@/lib/nyse-calendar';
import { boundaryOf } from '@/lib/boundary';
import { readPlanSchedule } from '@/lib/plan-schedule';
import { readStockBuyDates } from '@/lib/stock-store';
import { roleAccount } from '@/lib/portfolio';

/**
 * Everything the month calendar shows besides the plan (R8), for dates from..to:
 * - ex-dividend dates of the basket ETFs in force, from stored Tiingo bars with divCash > 0. A future ex-date shows only
 *   if the stored data has it; nothing is estimated.
 * - confirmed events from events_calendar (proposals and rejected ones live elsewhere and never show).
 * - for each past buy date given, whether the Schwab ledger has a buy in that week. Only dates that are buy dates under
 *   the user's own schedule (funding day + extra closed days, R15) count, whatever the browser sent.
 */
export async function readCalendarExtras(userId: string, from: string, to: string, buyDates: string[], today: string): Promise<CalendarExtras> {
    const db = await connectToDatabase();
    const [versions, schedule] = await Promise.all([readPolicyVersions(userId).catch(() => []), readPlanSchedule(userId)]);
    const basket = basketAt(versions, new Date());
    const past = buyDates.filter((d) => d <= today && cycleOfDate(d, schedule.closed, schedule.funding)).sort();
    const [bars, events, fills] = await Promise.all([
        marketDailyBarModel(db).find({ symbol: { $in: basket }, date: { $gte: from, $lte: to }, divCash: { $gt: 0 } }, { symbol: 1, date: 1 }).lean(),
        calendarEventModel(db).find({ userId, date: { $gte: from, $lte: to } }, { type: 1, symbol: 1, date: 1, quote: 1, url: 1 }).lean(),
        past.length
            ? fillModel(db).find({ userId, ...await visibleEntries(userId), account: await roleAccount(userId, 'etf'), qty: { $gt: 0 }, reinvestment: { $ne: true }, amountCents: { $ne: 0 }, effectiveDate: { $gte: past[0], $lte: today, $lt: buyWeekEnd(past.at(-1)!) } }, { effectiveDate: 1 }).lean()
            : Promise.resolve([]),
    ]);
    const out: CalendarExtras = { ex: {}, events: {}, filled: {}, stocks: {} };
    // R26: the stock plans' buy dates ahead (the stock group on /plan works them out the same way)
    const stocks = await readStockBuyDates(userId).catch(() => ({} as Record<string, string[]>));
    for (const [d, list] of Object.entries(stocks)) if (d >= from && d <= to) out.stocks![d] = list;
    for (const b of bars) (out.ex[b.date] ??= []).push(b.symbol);
    for (const e of events) (out.events[e.date] ??= []).push({ type: e.type as EventType, symbol: e.symbol, quote: e.quote, url: e.url });
    for (const d of past) {
        // In a boundary week (R17) the last buy's window ends at d1, so a fill made for d1 does not tick both days
        const b = boundaryOf(d, schedule.closed, schedule.funding);
        const end = b && b.last === d ? b.d1 : buyWeekEnd(d);
        out.filled[d] = fills.some((f) => f.effectiveDate >= d && f.effectiveDate < end);
    }
    return out;
}
