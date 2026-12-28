import { NextResponse } from 'next/server';
import { cronAuthorized } from '@/lib/ibkr/cron-auth';
import { syncStoredBars } from '@/lib/market/daily-bars';
import { updatePeriodStats } from '@/lib/market/period-stats';

export const dynamic = 'force-dynamic';

// Daily-bar fill (R18), called by the host's crontab daily after 20:00 New York time (after Tiingo's 8 PM EST correction window) with CRON_SECRET.
// Brings every stored symbol's bars up to date (R54), then fills the volume of rows stored before R71, at most 20 Tiingo
// requests a run (Power: the stored cap, 6,000 by default, R72). The answer has counts only.
export async function POST(request: Request) {
    if (!cronAuthorized(request.headers)) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
    try {
        // scripts/backfill-volume.mjs (R71) calls with ?trigger=manual: its runs fill volume, they aren't the crontab's
        // daily run, so they don't reset the "last run" label (R64)
        const trigger = new URL(request.url).searchParams.get('trigger') === 'manual' ? 'manual' : 'cron';
        const result = await syncStoredBars(new Date(), trigger);
        // R73: then the grid's table (market_period_stats), for the symbols that got a new bar. Not awaited: on Power
        // that is thousands of symbols, and the crontab's call should not wait for it (logged as [period-stats]).
        void updatePeriodStats().catch(() => console.warn('[sync-bars] period statistics update failed'));
        const ok = !result.failed && (!result.stoppedBy || result.stoppedBy === 'budget');
        const complete = ok && !result.remaining && !result.volumeRemaining && !result.stoppedBy;
        return NextResponse.json({ ok, complete, ...result });
    } catch (e) {
        console.error('[sync-bars] failed:', e instanceof Error ? e.message : e);
        return NextResponse.json({ ok: false, error: 'failed' }, { status: 500 });
    }
}
