'use server';

import { requireUserId } from '@/lib/better-auth/auth';
import { nowInNewYork, isTradingDay } from '@/lib/nyse-calendar';
import { readPlanSchedule } from '@/lib/plan-schedule';
import { shadowBuyDates } from '@/lib/plan-dates';
import { syncShadow } from '@/lib/shadow/store';
import { CUTOFF } from '@/lib/shadow/account';

// A signed-in tab is enough. Never accept the user, date or clock from a browser.
export async function recordOpeningTrial() {
    const now = nowInNewYork();
    if (now.minutes !== CUTOFF || !isTradingDay(now.date)) return;
    const userId = await requireUserId();
    const schedule = await readPlanSchedule(userId);
    if (shadowBuyDates(now.date,schedule).includes(now.date)) await syncShadow(schedule,userId);
}
