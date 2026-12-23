'use client';

import InfoTip, { TipText } from '@/components/ui/info-tip';
import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useLocale, useTranslations } from 'next-intl';
import DataWindow, { ChartRow, type DataWindowControls } from '@/components/chart/DataWindow';
import ChartBoundary from '@/components/chart/ChartBoundary';
import type { WatchFeed } from '@/hooks/useWatchMarket';
import { sessionClose, intradaySpec, mergeLive } from '@/lib/chart/intraday';
import { bucketBars } from '@/lib/chart/live';
import type { ChartPoint } from '@/lib/chart/series';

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
export default function IntradayChart({ symbol, points, feed, dataWindow }: { symbol: string; points: readonly ChartPoint[]; feed: WatchFeed; dataWindow?: DataWindowControls }) {
    const t = useTranslations('Chart');
    const tw = useTranslations('Watch.live');
    const locale = useLocale();
    const [minutes, setMinutes] = useState(5);
    const day = feed.clock?.day;
    const session = feed.sessions[symbol];
    const data = session?.day === day ? session : null;
    const q = feed.current[symbol];
    // Retain elapsed five-minute buckets between REST refreshes, including Starter's longer cache window.
    const [ticks, setTicks] = useState<{ symbol: string; day: string; bars: ReturnType<typeof mergeLive> }>();
    useEffect(() => {
        if (!day || !q || q.day !== day || q.source === 'bars') return;
        setTicks(old => {
            const prev = old?.day === day && old.symbol === symbol ? old.bars : [];
            const bars = mergeLive(prev, q.price, new Date(q.at), day);
            return prev === bars ? old : { symbol, day, bars };
        });
    }, [day, symbol, q]);
    const bars = useMemo(() => {
        const confirmed = data?.bars ?? [];
        const lastTime = confirmed.at(-1)?.time ?? '';
        const extra = ticks?.day === day && ticks?.symbol === symbol ? ticks.bars.filter(b => b.time > lastTime) : [];
        const history = [...confirmed, ...extra];
        const current = day && q?.day === day && q.source !== 'bars' ? mergeLive(history, q.price, new Date(q.at), day) : history;
        return bucketBars(current, minutes);
    }, [day, data, q, minutes, ticks, symbol]);

    const prevClose = day ? prevCloseOf(points, day) : null;
    const spec = useMemo(() => intradaySpec(bars, prevClose, { price: t('price'), prevClose: t('intraday.prevClose') }), [bars, prevClose, t]);

    const [hover, setHover] = useState<string | null>(null);
    const open = !!dataWindow;
    useEffect(() => { setHover(null); }, [day, symbol, minutes, open]);
    const last = bars.at(-1);
    const selected = (hover && bars.find(b => b.time === hover)) || last;
    const windowPanel = dataWindow && <DataWindow controls={dataWindow} period="intraday" time={selected?.time ?? null}
        point={selected ? {
            open: selected.incomplete ? null : selected.open, high: selected.incomplete ? null : selected.high,
            low: selected.incomplete ? null : selected.low, close: selected.close, line: selected.close,
            provisional: selected === last && feed.clock?.phase === 'regular',
        } : null}
        outs={[]} settings={[]} lineLabel={t('price')} />;
    if (!day || !last) return <ChartRow panel={windowPanel}>
        {!day || session === undefined
            ? <div style={{ height: HEIGHT }} className="w-full animate-pulse rounded-lg bg-hover/60" aria-busy="true" />
            : <div style={{ height: HEIGHT }} className="grid w-full place-items-center px-6 text-center text-[13px] text-faint" data-intraday="empty">{t('intraday.unavailable')} {tw('check')}</div>}
    </ChartRow>;
    const change = prevClose ? last.close - prevClose : null;
    const sign = (x: number) => (x > 0 ? '+' : x < 0 ? '−' : '');

    return (
        <div className="flex flex-col gap-2" data-intraday>
            <p className="num flex flex-wrap items-center gap-x-1 text-[12.5px]">
                <InfoTip label={t('intraday.session', { date: day, close: sessionClose(day) === 780 ? '13:00' : '16:00' })} guide="market">
                    <TipText>{t('intraday.iexNote')}</TipText>
                    {data?.plan === 'starter' && <TipText>{t('intraday.starterNote')}</TipText>}
                </InfoTip>
                {t('intraday.session', { date: day, close: sessionClose(day) === 780 ? '13:00' : '16:00' })}
                {change !== null && prevClose ? ` · ${t('intraday.change', { change: `${sign(change)}${Math.abs(change).toFixed(2)}`, pct: `${sign(change)}${Math.abs((change / prevClose) * 100).toFixed(2)}%` })}` : ''}
                <select aria-label={tw('interval')} className="ms-auto h-7 rounded-md border border-input bg-background px-1.5" value={minutes}
                    onChange={e => setMinutes(Number(e.target.value))}>
                    {[5, 15, 30, 60].map(n => <option key={n} value={n}>{tw('minutes', { n })}</option>)}
                </select>
            </p>
            <ChartRow panel={windowPanel}>
                <div className="min-w-0 flex-1">
                    <ChartBoundary fallback={<div style={{ height: HEIGHT }} className="grid place-items-center text-[13px] text-faint">{t('loadFailed')}</div>}>
                        <PriceChart spec={spec} height={HEIGHT} locale={locale} intraday onHover={dataWindow ? setHover : undefined} />
                    </ChartBoundary>
                </div>
            </ChartRow>
        </div>
    );
}
