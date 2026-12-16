import { NextResponse } from 'next/server';
import { cronAuthorized } from '@/lib/ibkr/cron-auth';
import { syncStoredBars } from '@/lib/market/daily-bars';

export const dynamic = 'force-dynamic';

// Daily-bar fill (R18), called by the router's crontab at 09:30 Singapore time (after Tiingo's 8 PM EST correction window) with CRON_SECRET.
// Brings every stored symbol's bars up to date (R54), at most 20 Tiingo requests a run (Power: the stored cap, 6,000 by default, R72). The answer has counts only.
export async function POST(request: Request) {
    if (!cronAuthorized(request.headers)) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
    try {
        const result = await syncStoredBars();
        return NextResponse.json({ ...result, ok: result.failed === 0 });
    } catch (e) {
        console.error('[sync-bars] failed:', e instanceof Error ? e.message : e);
        return NextResponse.json({ ok: false, error: 'failed' }, { status: 500 });
    }
}
