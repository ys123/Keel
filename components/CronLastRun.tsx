'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations, useTimeZone } from 'next-intl';
import { whenFormat } from '@/lib/display-time';

// R64: a job the router's crontab runs (IBKR pull, daily-bar fill). The app can't know the crontab ran on time, so it
// shows when the job last ran and, after more than 26 hours, says to check the router.
export const CRON_LATE_MS = 26 * 3600_000;

export function cronRunState(at: string | null | undefined, now = Date.now()): 'never' | 'ok' | 'late' {
    if (!at) return 'never';
    const t = Date.parse(at);
    if (!Number.isFinite(t)) return 'never';
    return now - t > CRON_LATE_MS ? 'late' : 'ok';
}

export default function CronLastRun({ at, usual }: { at: string | null | undefined; usual: string }) {
    const t = useTranslations('CronLastRun');
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const [now, setNow] = useState<number | null>(null);
    useEffect(() => setNow(Date.now()), []);
    if (now === null) return <span data-testid="cron-last-run">{t('usual', { time: usual })}</span>;
    const state = cronRunState(at, now);
    const when = at ? new Date(at).toLocaleString(locale, whenFormat(timeZone)) : '';
    return (
        <span data-testid="cron-last-run" data-state={state}>
            {state === 'never' ? t('never', { time: usual }) : t('last', { when, time: usual })}
            {state === 'late' && <span className="text-down"> · {t('late')}</span>}
            {/* Test report BUG-07: a manual pull is not a run of the crontab; say plainly that the crontab never ran */}
            {state === 'never' && <span className="text-down"> · {t('neverCheck')}</span>}
        </span>
    );
}
