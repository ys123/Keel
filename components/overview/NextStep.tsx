import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { addDays, type Cycle } from '@/lib/nyse-calendar';
import { weekKey } from '@/lib/chart/series';
import type { StatusLine } from '@/lib/overview/status';
import StatusBar from '@/components/StatusBar';

export default function NextStep({ cycle, today, status, etf, stocks, placed, completed, recorded = 0, symbols = [], planKnown = true, needsReview = false, notStarted = false }: {
    cycle: Cycle | null; today: string; status: StatusLine[]; etf: number; stocks: number;
    placed: boolean; filled: boolean; completed: string[]; recorded?: number; symbols?: string[]; planKnown?: boolean; needsReview?: boolean;
    /** Empty ledger: the current cycle began before the account did, so its slot index is not progress (L2-F1). */
    notStarted?: boolean;
}) {
    const t = useTranslations('Dashboard');
    const locale = useLocale();
    const date = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString(locale,
        { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    return <section data-next className="card flex min-w-0 flex-col gap-3 p-4 min-[900px]:col-start-2 min-[900px]:row-start-1"
        style={{ background: 'color-mix(in oklch, var(--brand) 8%, var(--card))', borderColor: 'color-mix(in oklch, var(--brand) 46%, transparent)' }}>
        <h2 className="text-sm text-faint">{t('next')}</h2>
        <StatusBar lines={status} />
        <div className="order-2 rounded-lg border border-line p-3 min-[900px]:order-none">
            <p className="text-sm font-semibold">{t('weekRecords')}</p>
            <p className="text-xs text-faint">{weekKey(today)} – {addDays(weekKey(today), 6)}</p>
            <p className="mt-1 text-sm">{t('recordedBuys', { count: recorded })}{symbols.length ? ` · ${symbols.join(', ')}` : ''}</p>
            <Link href="/ledger" className="text-xs text-brand-ink underline">{t('openLedger')}</Link>
        </div>
        {cycle ? <>
            <div className="order-1 min-[900px]:order-none">
                <p className="mb-1 text-[13px] text-faint">{t('nextPlan')} · {notStarted && completed.length === 0
                    ? t('nextPlanNotStarted', { month: cycle.key })
                    : t('nextBuyIn', { index: cycle.dates.indexOf(cycle.next) + 1, count: cycle.dates.length, month: cycle.key })}</p>
                <time className="num text-2xl font-bold" dateTime={cycle.next}>{cycle.next === today ? t('today') : date(cycle.next)}</time>
                <p className="mt-1 text-sm">{planKnown ? t('counts', { etf, stocks }) + (placed ? ' · ' + t('placed') : '') : t('planUnknown')}</p>
            </div>
            <div className="order-3 min-[900px]:order-none">
                <p className="mb-1.5 text-[12px] text-faint">{t(completed.length ? 'recordedDates' : 'recordedDatesNone')}</p>
                <div className="flex flex-wrap gap-1.5">{cycle.dates.map(d => {
                    const done = completed.includes(d);
                    return <time key={d} dateTime={d} title={date(d)} className={`num grow rounded-md border px-1 py-1.5 text-center text-xs ${done ? 'border-transparent bg-up-soft text-up' : d === cycle.next ? 'border-brand' : 'border-line text-faint'}`}>
                        {d.slice(5).replace('-', '/')}{done && ' ✓'}
                    </time>;
                })}</div>
            </div>
        </> : <span>—</span>}
        {recorded > 0 && <p className="order-3 text-[12px] text-faint min-[900px]:order-none">{t('checkOpenOrders')}</p>}
        <Link className="btn btn-primary order-4 mt-auto w-full" href={needsReview ? '/ledger#records' : '/plan'}>{t(needsReview ? 'reviewRecords' : 'goPlan')}</Link>
    </section>;
}
