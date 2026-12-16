#!/usr/bin/env node
// R71: one-off volume backfill. Daily bars stored before R71 have no volume; this fills it for every stored symbol by
// calling the app's own daily-bar fill (POST /api/market/sync-bars) again and again until no symbol is waiting. Each
// symbol costs one Tiingo request (its history once more), counted against the same hourly and daily caps as
// everything else (R72): when the hourly cap is reached the script waits ten minutes and goes on. Only volume and
// adjVolume are written; prices, dividends, splits and fetchedAt stay as they are. Interrupt it any time (Ctrl-C, a
// restart): the app remembers which symbols are done, and running it again continues from there.
//
//   docker exec openstock node scripts/backfill-volume.mjs
//
// Not needed for the backfill to happen: the daily crontab run (sync-bars.sh) fills the same symbols with whatever
// requests it has left, so without this script it simply takes a few more days. Uses CRON_SECRET from the container's
// environment and http://127.0.0.1:3000 (APP_URL overrides). Prints counts only.

import { runBackfill } from '../lib/market/backfill-volume-loop.mjs';

const APP_URL = (process.env.APP_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const SECRET = process.env.CRON_SECRET || '';
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const log = (m) => console.log(`${stamp()} backfill-volume: ${m}`);

if (!SECRET) {
    log('CRON_SECRET is not set (run it inside the app container: docker exec openstock node scripts/backfill-volume.mjs)');
    process.exit(1);
}

const post = async () => {
    const res = await fetch(`${APP_URL}/api/market/sync-bars?trigger=manual`, {
        method: 'POST',
        headers: { 'x-cron-secret': SECRET },
        signal: AbortSignal.timeout(30 * 60_000),
    });
    return res.json();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const out = await runBackfill({ post, sleep, log });
log(out.ok
    ? `done: ${out.filled} symbol(s) filled in ${out.rounds} round(s)`
    : `stopped (${out.reason}) after ${out.rounds} round(s), ${out.filled} filled${out.remaining != null ? `, ${out.remaining} waiting` : ''}: run it again to continue`);
process.exit(out.ok ? 0 : 1);
