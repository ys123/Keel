'use client';

import InfoTip, { TipText } from '@/components/ui/info-tip';
import { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useLocale, useTranslations } from 'next-intl';
import ChartBoundary from '@/components/chart/ChartBoundary';
import type { IntradayData } from '@/lib/actions/chart.actions';
import { CLOSE_MINUTES, intradaySpec, mergeLive, type IntradayBar } from '@/lib/chart/intraday';
import { INTRADAY_TTL_MS } from '@/lib/tiingo-plan';
import { nowInNewYork } from '@/lib/nyse-calendar';
import type { ChartPoint } from '@/lib/chart/series';
import { useLiveQuotes } from '@/hooks/useLiveQuotes';
import { getIntraday } from '@/lib/background/client';

const HEIGHT = 380;
const PriceChart = dynamic(() => import('@/components/chart/PriceChart'), {
    ssr: false,
    loading: () => <div style={{ height: HEIGHT }} className="animate-pulse rounded-lg bg-hover/60" aria-busy="true" />,
});

/** The previous session's close: the last daily close before `day`. */
export const prevCloseOf = (points: readonly ChartPoint[], day: string): number | null => {
    for (let i = points.length - 1; i >= 0; i--) if (points[i].date < day) return points[i].price;
    return null;
};

// R30: the one-day view. Five-minute IEX bars from Tiingo with the live price from the existing stream folded into
// the last bar; yesterday's close as a dotted line; the change in neutral colour with its sign. No volume (IEX is one
// exchange), no pre- or after-market, no VWAP.
export default function IntradayChart({ symbol, points }: { symbol: string; points: readonly ChartPoint[] }) {
    const t = useTranslations('Chart');
    const locale = useLocale();
    const [data, setData] = useState<IntradayData | null | 'loading'>('loading');
    const [bars, setBars] = useState<readonly IntradayBar[]>([]);
    const live = useLiveQuotes([symbol]);
    const quote = live[symbol];
    const lastQuote = useRef(quote);
    useEffect(() => { lastQuote.current = quote; }, [quote]);

    // Loaded once, then asked again as often as the plan's cache allows (Power every minute, Starter every 15) while
    // the session is open and the tab is in front: without stream ticks the bars would otherwise stop at page load.
    useEffect(() => {
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const apply = (d: IntradayData | null) => {
            setData(d);
            const q = lastQuote.current;
            const fresh = d?.bars ?? [];
            setBars(d && q?.c ? mergeLive(fresh, q.c, q.t ? new Date(q.t * 1000) : new Date(), d.day) : fresh);
        };
        let shown: IntradayData | null = null;
        const schedule = () => {
            const ny = nowInNewYork();
            if (!shown || shown.day !== ny.date || ny.minutes >= CLOSE_MINUTES) return; // a finished session doesn't change
            const wait = INTRADAY_TTL_MS[shown.plan];
            timer = setTimeout(function tick() {
                if (document.visibilityState === 'hidden') timer = setTimeout(tick, wait);
                else void load(false);
            }, wait);
        };
        const load = (first: boolean): Promise<void> => getIntraday(symbol).then((d) => {
            if (cancelled) return;
            if (first || d) { apply(d); shown = d ?? shown; } // a failed refresh keeps what is on screen
            schedule();
        }).catch(() => {
            if (cancelled) return;
            if (first) setData(null);
            else schedule();
        });
        setData('loading');
        void load(true);
        return () => { cancelled = true; if (timer) clearTimeout(timer); };
    }, [symbol]);

    const day = data && data !== 'loading' ? data.day : null;
    useEffect(() => {
        if (!day || !quote?.c) return;
        const at = quote.t ? new Date(quote.t * 1000) : new Date();
        setBars((b) => mergeLive(b, quote.c!, at, day));
    }, [quote?.c, quote?.t, day]);

    const prevClose = day ? prevCloseOf(points, day) : null;
    const spec = useMemo(() => intradaySpec(bars, prevClose, { price: t('price'), prevClose: t('intraday.prevClose') }), [bars, prevClose, t]);

    if (data === 'loading') return <div style={{ height: HEIGHT }} className="animate-pulse rounded-lg bg-hover/60" aria-busy="true" />;
    if (!data || !bars.length) {
        return <div style={{ height: HEIGHT }} className="grid place-items-center px-6 text-center text-[13px] text-faint" data-intraday="empty">{t('intraday.unavailable')}</div>;
    }
    const last = bars[bars.length - 1].close;
    const change = prevClose ? last - prevClose : null;
    const sign = (x: number) => (x > 0 ? '+' : x < 0 ? '−' : '');

    return (
        <div className="flex flex-col gap-2" data-intraday>
            <p className="num flex flex-wrap items-center gap-x-1 text-[12.5px]">
                <InfoTip label={t('intraday.session', { date: data.day })} guide="market">
                    <TipText>{t('intraday.iexNote')}</TipText>
                    {data.plan === 'starter' && <TipText>{t('intraday.starterNote')}</TipText>}
                </InfoTip>
                {t('intraday.session', { date: data.day })}
                {change !== null && prevClose ? ` · ${t('intraday.change', { change: `${sign(change)}${Math.abs(change).toFixed(2)}`, pct: `${sign(change)}${Math.abs((change / prevClose) * 100).toFixed(2)}%` })}` : ''}
            </p>
            <ChartBoundary fallback={<div style={{ height: HEIGHT }} className="grid place-items-center text-[13px] text-faint">{t('loadFailed')}</div>}>
                <PriceChart spec={spec} height={HEIGHT} locale={locale} intraday />
            </ChartBoundary>
        </div>
    );
}
