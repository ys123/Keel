'use client';

import { useMemo } from 'react';
import { useLocale, useTimeZone, useTranslations } from 'next-intl';
import { quoteState, type Snapshot } from '@/lib/chart/live';
import type { WatchFeed } from '@/hooks/useWatchMarket';
import type { WatchData } from '@/lib/chart/store';
import { watchWindowStart, type WatchRange } from '@/lib/chart/spec';
import { addDays, nextTradingDay } from '@/lib/nyse-calendar';
import InfoTip from '@/components/ui/info-tip';

// Timestamps are local to the viewer. Session dates and candle keys remain in New York.
function useQuoteTime() {
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    return useMemo(() => new Intl.DateTimeFormat(locale, {
        timeZone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
        second: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
    }), [locale, timeZone]);
}
// The intraday axis and session date are both Eastern. Keep the full local date for
// other zones, where a late US quote may already be on the following day.
function panelTime(local: Intl.DateTimeFormat, at: number, compact = false) {
    const eastern = local.resolvedOptions().timeZone === 'America/New_York';
    if (!compact && !eastern) return local.format(at);
    const parts = local.formatToParts(at);
    const zone = eastern ? 'ET' : parts.find(p => p.type === 'timeZoneName')?.value;
    return parts.filter(p => ['hour', 'minute', 'second'].includes(p.type)).map(p => p.value).join(':') + ' ' + (zone ?? '');
}

import { chartPrice } from '@/lib/chart/display-value';
const dollars = (x: number) => '$' + chartPrice(x);
const pct = (p: number) => (p > 0 ? '+' : '') + (p * 100).toFixed(2) + '%';

export function QuoteBadge({ feed, symbol, date, blocked }: { feed: WatchFeed; symbol: string; date: string; blocked?: boolean }) {
    const t = useTranslations('Watch.live');
    const local = useQuoteTime();
    const { clock, current, online, failed } = feed;
    if (!clock) return null;
    const q = current[symbol];
    const state = blocked ? 'gap' : quoteState(clock, date, q, online, failed);
    const source = state !== 'closed' && q?.day === clock.day ? q : null;
    const color = state === 'live' ? 'text-primary' : state === 'closed' ? 'text-muted-foreground' : 'text-warn';
    return <span className={'inline-flex items-center gap-1 ' + color} data-feed-state={state}
        title={source ? t(source.source) + ' · ' + local.format(source.at) : date}>
        <span aria-hidden className="size-1.5 rounded-full bg-current" />{t(state)}
    </span>;
}

export function QuoteControls({ feed }: { feed: WatchFeed }) {
    const t = useTranslations('Watch.live');
    if (!feed.clock) return null;
    return (
        <div className="flex items-center gap-1">
            <InfoTip label={t('info')} guide="market" align="end">{t('hint')}</InfoTip>
            <select aria-label={t('pace')} title={t('pace')} value={feed.pace} onChange={e => feed.setPace(Number(e.target.value))}
                className="h-7 rounded-md border border-input bg-background px-1.5">
                {[1, 5, 15].map(n => <option key={n} value={n}>{t('seconds', { n })}</option>)}
            </select>
        </div>
    );
}

function Change({ label, value }: { label: string; value: number }) {
    return <div className="min-w-0">
        <dt className="text-[12px] text-muted-foreground">{label}</dt>
        <dd className={'mt-0.5 text-[17px] font-semibold leading-tight ' + (value > 0 ? 'text-up' : value < 0 ? 'text-down' : '')}>{pct(value)}</dd>
    </div>;
}

export default function WatchQuote({ series, feed, range, intraday, candles, panel = false, compact = false }: {
    series: WatchData[]; feed: WatchFeed; range: WatchRange; intraday: boolean; candles: boolean; panel?: boolean; compact?: boolean;
}) {
    const t = useTranslations('Watch.live');
    const local = useQuoteTime();
    const { clock, current, extended } = feed;
    if (!clock || !series.length) return null;
    return <div data-watch-quotes={compact ? undefined : true} className={compact ? '@min-[680px]:hidden' : panel ? 'border-b border-line-strong py-3 text-[12px]'
        : 'flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line pb-2 text-[12px]'}>
        {series.map(d => {
            const last = d.points.at(-1);
            if (!last) return null;
            const q = current[d.symbol];
            const latest = q?.day === clock.day && d.lastDate < clock.day ? q : null;
            const extendedQuote: Snapshot | undefined = extended[d.symbol];
            const projected = last.date > d.lastDate;
            const blocked = !!latest && !projected;
            const prev = projected ? d.points.at(-2) : last;
            const today = projected && prev && prev.price > 0 ? last.price / prev.price - 1 : null;
            const price = dollars(latest?.price ?? last.price);
            const badge = <QuoteBadge feed={feed} symbol={d.symbol} date={d.lastDate} blocked={blocked} />;
            if (compact) {
                const prior = d.points.at(-2);
                // Without a tick, show only a change between adjacent trading sessions.
                const change = today ?? (!blocked && prior && prior.price > 0 && nextTradingDay(addDays(prior.date, 1)) === last.date
                    ? last.price / prior.price - 1 : null);
                return <div key={d.symbol} data-mobile-quote={d.symbol} className="num flex items-baseline gap-2 whitespace-nowrap text-[12px]">
                    <strong className="text-[15px]">{price}</strong>
                    <span className={change && change > 0 ? 'text-up' : change && change < 0 ? 'text-down' : ''}>{change === null ? '—' : pct(change)}</span>
                    <span className="truncate">{badge}</span>
                    <time className="ms-auto shrink-0 text-muted-foreground" title={latest ? local.format(latest.at) : last.date}
                        dateTime={latest ? new Date(latest.at).toISOString() : last.date}>
                        {latest ? panelTime(local, latest.at, true) : last.date}
                    </time>
                </div>;
            }
            const from = watchWindowStart(range, last.date, d.firstBuy);
            const base = from ? d.points.find(p => p.date >= from) : d.points[0];
            const period = !intraday && !blocked && base && base !== last && base.price > 0 ? last.price / base.price - 1 : null;
            const source = latest && <span className="text-muted-foreground">{t(latest.source)} · <time
                dateTime={new Date(latest.at).toISOString()} title={local.format(latest.at)} className="whitespace-nowrap">
                {panel ? panelTime(local, latest.at) : local.format(latest.at)}
            </time></span>;
            const priceOnly = candles && !latest?.ohl;
            const note = projected && !intraday && t(priceOnly ? 'priceOnly' : 'estimate');
            const extra = extendedQuote?.day === clock.date && (clock.phase === 'pre' || clock.phase === 'post') &&
                <span className="text-muted-foreground" data-extended>{t(clock.phase)} {dollars(extendedQuote.price)} · {local.format(extendedQuote.at)}</span>;
            if (panel) return <div key={d.symbol} className="num flex min-w-0 flex-col gap-2" data-watch-quote={d.symbol}>
                <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="text-[14px] font-bold">{d.symbol}</span>{badge}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[28px] font-bold leading-tight tracking-tight">{price}</span>
                    {note && <span className="rounded border border-warn/50 px-1.5 py-0.5 text-[11px] font-medium text-warn">{note}</span>}
                </div>
                {(today !== null || period !== null) && <dl className="grid grid-cols-2 divide-x divide-line-strong [&>:nth-child(2)]:ps-3">
                    {today !== null && <Change label={t('today')} value={today} />}
                    {period !== null && <Change label={t('period')} value={period} />}
                </dl>}
                {source && <div className="text-[11.5px]">{source}</div>}
                {extra}
            </div>;
            return <div key={d.symbol} className="num flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1" data-watch-quote={d.symbol}>
                <span className="font-semibold">{d.symbol}</span>
                <span className="text-[16px] font-bold">{price}</span>
                {today !== null && <span>{t('today')} {pct(today)}</span>}
                {period !== null && <span className="text-muted-foreground">{t('period')} {pct(period)}</span>}
                {badge}
                {source}
                {note && <span className="text-faint">{note}</span>}
                {extra}
            </div>;
        })}
        {!compact && !panel && <div className="ms-auto"><QuoteControls feed={feed} /></div>}
    </div>;
}
