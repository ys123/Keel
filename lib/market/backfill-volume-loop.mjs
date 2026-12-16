// R71: the loop behind scripts/backfill-volume.mjs, as a plain module so the tests can drive it with a fake clock.
// Each round is one POST /api/market/sync-bars (the same fill the crontab runs: bars first, then the volume of rows
// stored before R71, inside the run's request limit and Tiingo's hourly and daily caps, R72). The server remembers
// which symbols are done (market_bar_status.volumeFilledAt), so stopping the script, a restart of the app or a run cut
// short by the hourly cap loses nothing: the next round, or the next run of the script, starts where it stopped.

/** After a round stopped by the hourly cap: the cap counts the last hour, so a few minutes frees some of it. */
export const BUDGET_WAIT_MS = 10 * 60_000;
/** Between rounds that ended for another reason (the run's own limit). */
export const NEXT_ROUND_MS = 5_000;
/** Rounds in a row that fill nothing before the script gives up (network down, Tiingo failing). */
export const MAX_IDLE_ROUNDS = 3;

/**
 * post(): one sync-bars call, resolving to its JSON answer (throws on a network error or a non-JSON answer).
 * Returns { ok, filled, remaining, rounds, reason }.
 */
export async function runBackfill({ post, sleep, log = () => {}, maxRounds = 500 }) {
    let filled = 0;
    let idle = 0;
    for (let round = 1; round <= maxRounds; round++) {
        let r;
        try {
            r = await post();
        } catch (e) {
            log(`round ${round}: request failed (${e instanceof Error ? e.message : e})`);
            if (++idle >= MAX_IDLE_ROUNDS) return { ok: false, filled, remaining: null, rounds: round, reason: 'request' };
            await sleep(NEXT_ROUND_MS * 12);
            continue;
        }
        if (r && r.error === 'unauthorized') return { ok: false, filled, remaining: null, rounds: round, reason: 'unauthorized' };
        const got = Number(r?.volumeFilled) || 0;
        const remaining = Number.isFinite(Number(r?.volumeRemaining)) ? Number(r.volumeRemaining) : null;
        filled += got;
        log(`round ${round}: volume filled ${got}, waiting ${remaining ?? '?'}, bars behind ${r?.remaining ?? '?'}, requests ${r?.requests ?? '?'}${r?.stoppedBy ? `, stopped by ${r.stoppedBy}` : ''}`);
        if (r?.stoppedBy === 'invalidKey' || r?.stoppedBy === 'rateLimited') {
            return { ok: false, filled, remaining, rounds: round, reason: r.stoppedBy };
        }
        if (remaining === 0 && !(Number(r?.remaining) > 0)) return { ok: true, filled, remaining: 0, rounds: round, reason: 'done' };
        if (got > 0 || Number(r?.added) > 0 || Number(r?.updated) > 0) idle = 0;
        else if (r?.stoppedBy !== 'budget' && ++idle >= MAX_IDLE_ROUNDS) return { ok: false, filled, remaining, rounds: round, reason: 'no-progress' };
        await sleep(r?.stoppedBy === 'budget' ? BUDGET_WAIT_MS : NEXT_ROUND_MS);
    }
    return { ok: false, filled, remaining: null, rounds: maxRounds, reason: 'max-rounds' };
}
