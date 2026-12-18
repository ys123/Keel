import { NextResponse } from 'next/server';
import { cronAuthorized } from '@/lib/ibkr/cron-auth';
import { syncAllIbkr } from '@/lib/ibkr/sync';

export const dynamic = 'force-dynamic';

// Daily IBKR Flex pull (R10), called by the host's crontab daily after the US close with CRON_SECRET. The answer has
// counts only: no user ids, no tokens.
export async function POST(request: Request) {
    if (!cronAuthorized(request.headers)) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
    try {
        const result = await syncAllIbkr();
        return NextResponse.json({ ...result, ok: result.errors.length === 0 });
    } catch (e) {
        console.error('[ibkr-sync] failed:', e instanceof Error ? e.message : e);
        return NextResponse.json({ ok: false, error: 'failed' }, { status: 500 });
    }
}
