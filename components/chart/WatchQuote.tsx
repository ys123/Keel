'use client';

import { useMemo } from 'react';
import { useLocale, useTimeZone, useTranslations } from 'next-intl';
import { quoteState, type Snapshot } from '@/lib/chart/live';
import type { WatchFeed } from '@/hooks/useWatchMarket';
import type { WatchData } from '@/lib/chart/store';
import { windowStart, type WatchRange } from '@/lib/chart/spec';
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
const dollars = (x: number) => '$' + x.toFixed(2);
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

export default function WatchQuote({ series, feed, range, intraday, candles }: {
    series: WatchData[]; feed: WatchFeed; range: WatchRange; intraday: boolean; candles: boolean;
}) {
    const t = useTranslations('Watch.live');
    const local = useQuoteTime();
    const { clock, current, extended } = feed;
    if (!clock || !series.length) return null;
    return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line pb-2 text-[12px]" data-watch-quotes>
        {series.map(d => {
            const last = d.points.at(-1);
            if (!last) return null;
            const q = current[d.symbol];
            const latest = q?.day === clock.day && d.lastDate < clock.day ? q : null;
            const extendedQuote: Snapshot | undefined = extended[d.symbol];
            const from = windowStart(range, last.date, null);
            const base = from ? d.points.find(p => p.date >= from) : d.points[0];
            const projected = last.date > d.lastDate;
            const blocked = !!latest && !projected;
            const prev = projected ? d.points.at(-2) : last;
            return <div key={d.symbol} className="num flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1" data-watch-quote={d.symbol}>
                <span className="font-semibold">{d.symbol}</span>
                <span className="text-[16px] font-bold">{dollars(latest?.price ?? last.price)}</span>
                {projected && prev && <span>{t('today')} {pct(last.price / prev.price - 1)}</span>}
                {!intraday && !blocked && base && base !== last && <span className="text-muted-foreground">{t('period')} {pct(last.price / base.price - 1)}</span>}
                <QuoteBadge feed={feed} symbol={d.symbol} date={d.lastDate} blocked={blocked} />
                {latest && <span className="text-muted-foreground">{t(latest.source)} · {local.format(latest.at)}</span>}
                {projected && !intraday && <span className="text-faint">{candles && !latest?.ohl ? t('priceOnly') : t('estimate')}</span>}
                {extendedQuote?.day === clock.date && (clock.phase === 'pre' || clock.phase === 'post') &&
                    <span className="text-muted-foreground" data-extended>{t(clock.phase)} {dollars(extendedQuote.price)} · {local.format(extendedQuote.at)}</span>}
            </div>;
        })}
        <div className="ms-auto flex items-center gap-1">
            <InfoTip label={t('info')} guide="market" align="end">{t('hint')}</InfoTip>
            <select aria-label={t('pace')} title={t('pace')} value={feed.pace} onChange={e => feed.setPace(Number(e.target.value))}
                className="h-7 rounded-md border border-input bg-background px-1.5">
                {[1, 5, 15].map(n => <option key={n} value={n}>{t('seconds', { n })}</option>)}
            </select>
        </div>
    </div>;
}
