'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { markFor, monthCells, NO_EXTRAS, safeUrl, type BuyInfo, type CalendarExtras } from '@/lib/calendar/month';
import { addDays, shiftMonth, ymd } from '@/lib/nyse-calendar';
import { cn } from '@/lib/utils';
import { getCalendarExtras } from '@/lib/background/client';

// The month calendar (R8), the same component on /plan and Overview. The plan's buy days with their amounts come from
// the caller (the order card's own functions); this adds NYSE closures, ex-dividend dates of the basket, confirmed
// events and, for past buy days, whether the ledger has the fill. One marker per day; tap a day for its details.
export default function MonthCalendar({ today, next, closed, buyInfo, noteFor, fmt, hint }: {
    today: string;
    next: string | null;
    closed: ReadonlySet<string>;
    buyInfo: (s: string) => BuyInfo | null;
    noteFor: (s: string) => string;
    fmt: (s: string, opts?: Intl.DateTimeFormatOptions) => string;
    hint?: string; // shown while no day is selected
}) {
    const t = useTranslations('Calendar');
    const tc = useTranslations('Calculator');
    const te = useTranslations('PendingEvents');
    const locale = useLocale();
    const [shown, setShown] = useState<[number, number] | null>(null);
    const [sel, setSel] = useState<string | null>(null);
    const anchor = next ?? today;
    const [cy, cm] = shown ?? [Number(anchor.slice(0, 4)), Number(anchor.slice(5, 7))];
    const { lead, dates } = monthCells(cy, cm);
    const buyDates = dates.filter((s) => { const b = buyInfo(s); return !!b && !b.skip; });
    const key = `${cy}-${cm}:${buyDates.join(',')}`;

    const [extras, setExtras] = useState<{ key: string; data: CalendarExtras }>({ key: '', data: NO_EXTRAS });
    useEffect(() => {
        let cancelled = false;
        getCalendarExtras(dates[0], dates.at(-1)!, buyDates)
            .then((data) => { if (!cancelled) setExtras({ key, data }); })
            .catch(() => {});
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` covers the month and its buy dates
    }, [key]);
    const x = extras.key === key ? extras.data : NO_EXTRAS;
    const weekdays = Array.from({ length: 7 }, (_, i) => fmt(addDays('2026-11-30', i), { weekday: 'narrow' }));
    const move = (k: number) => { setShown(shiftMonth(cy, cm, k)); setSel(null); };
    const filledState = (s: string) => (s in x.filled ? (x.filled[s] ? 'filled' : s < today ? 'missed' : null) : null);

    const detail = sel && (() => {
        const b = buyInfo(sel);
        const state = b && !b.skip ? filledState(sel) : null;
        return (
            <div className="flex flex-col gap-1">
                <p>{noteFor(sel)}{state && <span className={cn('ms-1.5 font-semibold', state === 'filled' ? 'text-up' : 'text-down')}>{t(state)}</span>}</p>
                {(x.stocks?.[sel] ?? []).length > 0 && <p>{t('stockBuy', { symbols: x.stocks![sel].join(', ') })}</p>}
                {(x.ex[sel] ?? []).length > 0 && <p>{t('exDiv', { symbols: x.ex[sel].join(', ') })}</p>}
                {(x.events[sel] ?? []).map((e, i) => {
                    const url = safeUrl(e.url);
                    return (
                        <div key={i} className="rounded-md border border-line p-2">
                            <p className="font-semibold">{e.symbol} · {te(`types.${e.type}`)}</p>
                            <p className="text-faint" lang="en">“{e.quote}”</p>
                            {url && <a href={url} target="_blank" rel="noopener noreferrer" className="underline">{te('source')}</a>}
                        </div>
                    );
                })}
            </div>
        );
    })();

    return (
        <div className="flex flex-col gap-2 text-[13px]">
            <div className="flex items-center justify-between">
                <button type="button" className="icon-btn" aria-label={tc('prevMonth')} onClick={() => move(-1)}><ChevronLeft /></button>
                <b className="num">{fmt(ymd(cy, cm, 1), { year: 'numeric', month: 'long' })}</b>
                <button type="button" className="icon-btn" aria-label={tc('nextMonth')} onClick={() => move(1)}><ChevronRight /></button>
            </div>
            <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-faint">{weekdays.map((w, i) => <span key={i}>{w}</span>)}</div>
            <div className="grid grid-cols-7 gap-1" lang={locale}>
                {Array.from({ length: lead }, (_, i) => <span key={`x${i}`} />)}
                {dates.map((s, i) => {
                    const b = buyInfo(s);
                    const mark = markFor(s, closed, b, x);
                    const state = mark === 'buy' ? filledState(s) : null;
                    const weekend = new Date(`${s}T00:00:00Z`).getUTCDay() % 6 === 0;
                    return (
                        <button key={s} type="button" onClick={() => setSel(sel === s ? null : s)} data-date={s} data-mark={mark ?? ''}
                            className={cn('relative flex h-11 min-w-0 flex-col items-center justify-center rounded-lg text-[13px]',
                                (weekend || mark === 'closed') && 'text-faint', mark === 'closed' && 'line-through',
                                mark === 'buy' && 'bg-brand-soft font-semibold text-brand-ink', mark === 'merged' && 'border border-dashed border-brand text-brand-ink', state === 'missed' && 'ring-1 ring-down',
                                s === next && 'ring-2 ring-brand', s === today && 'underline', s === sel && 'outline outline-1')}>
                            {i + 1}
                            {mark === 'buy' && b && !b.skip && (
                                <span className="num text-[10px] leading-none">{state === 'filled' ? '✓' : b.amount ? `$${Math.round(b.amount / 100)}` : `${b.index}/${b.count}`}</span>
                            )}
                            {mark === 'merged' && b?.skip && b.into && <span className="num text-[10px] leading-none">→{Number(b.into.slice(8))}</span>}
                            {mark === 'event' && <span aria-hidden className="mt-0.5 size-1.5 rounded-full bg-down" />}
                            {mark === 'ex' && <span aria-hidden className="mt-0.5 size-1.5 rounded-full bg-up" />}
                            {(x.stocks?.[s] ?? []).length > 0 && <span aria-hidden data-stock-buy className="absolute end-1 top-1 size-1.5 rounded-full border border-brand" />}
                        </button>
                    );
                })}
            </div>
            <p className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-faint">
                <span><span aria-hidden className="me-1 inline-block size-2 rounded-sm bg-brand-soft" />{t('legendBuy')}</span>
                <span><span aria-hidden className="me-1 inline-block size-1.5 rounded-full bg-down" />{t('legendEvent')}</span>
                <span><span aria-hidden className="me-1 inline-block size-1.5 rounded-full bg-up" />{t('legendEx')}</span>
                <span><span aria-hidden className="me-1 inline-block size-1.5 rounded-full border border-brand" />{t('legendStock')}</span>
                <span className="line-through">{t('legendClosed')}</span>
            </p>
            <div className="text-faint">{detail || hint}</div>
        </div>
    );
}
