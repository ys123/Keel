import 'server-only';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { boundaryWeeks } from '@/lib/boundary';
import { readBoundaryChoices } from '@/lib/boundary-store';
import { getDailyBarsResult } from '@/lib/market/daily-bars';
import { auditBoundaryWeeks, type BoundaryAudit, type BoundaryWeekRow } from '@/lib/ledger/boundary-audit';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { monthlyPlan } from '@/lib/order-calc';
import { readOrderSettings } from '@/lib/order-settings-store';
import { planBuyDates } from '@/lib/plan-dates';
import { readPlanSchedule } from '@/lib/plan-schedule';
import { policyAt, settingsInForce } from '@/lib/policy';
import { readPolicyVersions } from '@/lib/policy-store';

const cents = (s: string | undefined) => Math.max(0, Math.round(Number(s ?? 0) * 100) || 0);

/** The review page's boundary-week table (R17): every boundary week so far, its choice ("split" unless chosen) and the
 *  dips after it, from stored bars of the policy's ETF in force on d1. Planned amounts: the month's amount split evenly. */
export async function getBoundaryReview(): Promise<BoundaryAudit> {
    const userId = await requireUserIdForRead();
    const today = nowInNewYork().date;
    const settings = await readOrderSettings(userId);
    const [schedule, choices, versions] = await Promise.all([readPlanSchedule(userId, settings), readBoundaryChoices(userId), readPolicyVersions(userId).catch(() => [])]);
    const weeks = boundaryWeeks(planBuyDates(today, schedule), schedule.closed, schedule.funding, today);
    const rows: BoundaryWeekRow[] = weeks.map((b) => ({
        last: b.last, d1: b.d1,
        symbol: settingsInForce(policyAt(versions, new Date(`${b.d1}T21:00:00Z`)).current).symbol,
        choice: choices[b.last] ?? 'split',
        lastAmount: monthlyPlan(cents(settings.month[b.lastCycle.key]), b.lastCycle.dates, 0)[b.last]?.amount ?? 0,
        d1Amount: monthlyPlan(cents(settings.month[b.d1Cycle.key]), b.d1Cycle.dates, 0)[b.d1]?.amount ?? 0,
    }));
    const bars: Record<string, { date: string; close: number; low: number; splitFactor?: number }[]> = {};
    for (const symbol of [...new Set(rows.map((r) => r.symbol))]) {
        const from = rows.find((r) => r.symbol === symbol)!.last;
        const res = await getDailyBarsResult(symbol, from, { storedOnly: true }).catch(() => null);
        bars[symbol] = (res?.bars ?? []).map((b) => ({ date: b.date, close: b.close, low: b.low, splitFactor: b.splitFactor }));
    }
    return auditBoundaryWeeks(rows, bars);
}
