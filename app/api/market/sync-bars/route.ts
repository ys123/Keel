import { NextResponse } from 'next/server';
import { cronAuthorized } from '@/lib/ibkr/cron-auth';
import { syncStoredBars } from '@/lib/market/daily-bars';
import { updatePeriodStats } from '@/lib/market/period-stats';

export const dynamic = 'force-dynamic';

// Daily-bar fill (R18), called by the router's crontab at 09:30 Singapore time (after Tiingo's 8 PM EST correction window) with CRON_SECRET.
// Brings every stored symbol's bars up to date (R54), at most 20 Tiingo requests a run (Power: the stored cap, 6,000 by default, R72). The answer has counts only.
export async function POST(request: Request) {
    if (!cronAuthorized(request.headers)) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
    try {
        const result = await syncStoredBars();
        // R73: then the grid's table (market_period_stats), for the symbols that got a new bar. Not awaited: on Power
        // that is thousands of symbols, and the crontab's call should not wait for it (logged as [period-stats]).
        void updatePeriodStats();
        return NextResponse.json({ ...result, ok: result.failed === 0 });
    } catch (e) {
        console.error('[sync-bars] failed:', e instanceof Error ? e.message : e);
        return NextResponse.json({ ok: false, error: 'failed' }, { status: 500 });
    }
}
