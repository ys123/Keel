import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { Cycle } from '@/lib/nyse-calendar';
import type { StatusLine } from '@/lib/overview/status';
import StatusBar from '@/components/StatusBar';

export default function NextStep({ cycle, today, status, etf, stocks, placed, filled, completed }: {
    cycle: Cycle | null; today: string; status: StatusLine[]; etf: number; stocks: number;
    placed: boolean; filled: boolean; completed: string[];
}) {
    const t = useTranslations('Dashboard');
    const locale = useLocale();
    const date = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString(locale,
        { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    return <section data-next className="card flex min-w-0 flex-col gap-3 p-4 min-[900px]:col-start-2 min-[900px]:row-start-1"
        style={{ background: 'color-mix(in oklch, var(--brand) 8%, var(--card))', borderColor: 'color-mix(in oklch, var(--brand) 46%, transparent)' }}>
        <h2 className="text-sm text-faint">{t('next')}</h2>
        <StatusBar lines={status} />
        {cycle ? <>
            <div>
                <p className="mb-1 text-xs text-faint">{t('nextBuyTitle')}</p>
                <time className="num text-2xl font-bold" dateTime={cycle.next}>{cycle.next === today ? t('today') : date(cycle.next)}</time>
                <p className="mt-1 text-sm">{t('thisWeek')} · {t('counts', { etf, stocks })} · {t(filled ? 'filled' : placed ? 'placed' : 'waiting')}</p>
            </div>
            <div>
                <p className="mb-1.5 text-xs text-faint">{t('buyDates')}</p>
                <div className="flex flex-wrap gap-1.5">{cycle.dates.map(d => {
                    const done = completed.includes(d);
                    return <time key={d} dateTime={d} title={date(d)} className={`num grow rounded-md border px-1 py-1.5 text-center text-xs ${done ? 'border-transparent bg-up-soft text-up' : d === cycle.next ? 'border-brand' : 'border-line text-faint'}`}>
                        {d.slice(5).replace('-', '/')}{done && ' ✓'}
                    </time>;
                })}</div>
            </div>
        </> : <span>—</span>}
        <Link className="btn btn-primary mt-auto w-full" href="/plan">{t('goPlan')}</Link>
    </section>;
}
