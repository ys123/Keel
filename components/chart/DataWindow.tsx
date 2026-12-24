'use client';

import type { ReactNode } from 'react';
import { Crosshair, Minus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import InfoTip from '@/components/ui/info-tip';
import { useLayerName } from '@/components/chart/LayersMenu';
import { formatLayerValue, layerValuesAt, type LayerOut } from '@/lib/chart/layers';
import type { LayerSetting } from '@/lib/chart/watch-layout';

export type DataWindowPoint = {
    open: number | null; high: number | null; low: number | null; close: number;
    line: number | null; volume?: number | null; provisional?: boolean;
};
export type DataWindowControls = { quote: ReactNode; onClose: () => void };

import { chartPrice as n2 } from '@/lib/chart/display-value';

// A container breakpoint also works with the app sidebar open or the chart in full screen.
// Keep the chart mounted when the data window opens or closes.
export function ChartRow({ children, panel }: { children: ReactNode; panel: ReactNode }) {
    return <div className="@container">
        <div className="flex flex-col gap-2 @min-[680px]:flex-row">
            <div className="flex min-w-0 flex-1 items-start gap-1.5">{children}</div>
            {panel}
        </div>
    </div>;
}

type Props = {
    time: string | null; point: DataWindowPoint | null; outs: LayerOut[]; settings: LayerSetting[]; lineLabel: string;
    period?: 'day' | 'week' | 'month' | 'intraday'; controls?: DataWindowControls;
};

// The quote comes from the workspace subscription. Only the lower section follows the crosshair.
export default function DataWindow({ time, point, outs, settings, lineLabel, period = 'day', controls }: Props) {
    const t = useTranslations('Watch.dataWindow');
    const name = useLayerName();
    const byUid = new Map(settings.map((s) => [s.uid, s]));
    const label = period === 'intraday' ? t('selectedTime') : period === 'day' ? t('selectedDay') : t('selectedPeriod');
    return (
        <aside className="num min-w-0 flex-none self-stretch rounded-xl border border-line-strong bg-background px-4 pb-3 text-[13px] @min-[680px]:w-[264px]" aria-label={t('title')} data-data-window>
            <div className="flex min-h-11 items-center gap-1.5 border-b border-line-strong">
                <h3 className="text-[15px] font-semibold">{t('title')}</h3>
                <InfoTip label={t('title')} guide="watch-tools">{t('info')}</InfoTip>
                {controls && <button type="button" className="btn btn-ghost -me-1.5 ms-auto size-8 p-0" onClick={controls.onClose}
                    aria-label={t('collapse')} title={t('collapse') + ' (D)'} data-dw-collapse>
                    <Minus className="size-4" aria-hidden />
                </button>}
            </div>
            {point && time && <p className="flex flex-wrap items-baseline gap-x-2 border-b border-line py-2 text-[12px] @min-[680px]:hidden" data-mobile-selected>
                <span className="text-faint">{label} · {time.replace('T', ' ')}</span><b>{t(point.provisional ? 'latest' : 'close')} {n2(point.close)}</b>
            </p>}
            {controls?.quote}
            {!time || !point ? <p className="pt-3 text-muted-foreground">{t('hint')}</p> : (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-1 pb-2 pt-3 font-semibold">
                        <span className="flex items-center gap-1.5"><Crosshair className="size-4 text-brand-ink" aria-hidden />{label}</span>
                        <time className="mono text-[12.5px]" dateTime={time} data-dw-time>{period === 'intraday' ? time.replace('T', ' ') + ' ET' : time}</time>
                    </div>
                    <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1.5 text-muted-foreground [&_dd]:text-end [&_dd]:font-medium [&_dd]:text-foreground">
                        <dt>{t('open')}</dt><dd data-dw="open">{n2(point.open)}</dd>
                        <dt>{t('high')}</dt><dd data-dw="high">{n2(point.high)}</dd>
                        <dt>{t('low')}</dt><dd data-dw="low">{n2(point.low)}</dd>
                        <dt>{point.provisional ? t('latest') : t('close')}</dt><dd data-dw="close">{n2(point.close)}</dd>
                        {typeof point.volume === 'number' && point.volume > 0 && <><dt>{t('volume')}</dt><dd data-dw="volume">{formatLayerValue(point.volume, 'vol')}</dd></>}
                        {point.line !== null && <><dt className="break-words" title={lineLabel}>{t('lineValue', { label: lineLabel })}</dt><dd data-dw="line">{n2(point.line)}</dd></>}
                    </dl>
                    {outs.map((o) => {
                        const s = byUid.get(o.uid);
                        if (!s || o.profile) return null;
                        const vals = layerValuesAt(o, time);
                        const title = name(s);
                        return <div key={o.uid} className="mt-2 border-t border-line-strong pt-2" data-dw-layer={o.uid}>
                            {vals.length !== 1 && <p className="truncate text-muted-foreground" title={title}>{title}</p>}
                            {vals.map((v) => (
                                <p key={v.key} className="flex justify-between gap-2">
                                    <span className="truncate text-muted-foreground" title={title}>{vals.length === 1 ? title : v.key}</span>
                                    <span className="font-medium" data-dw-value={o.uid + ':' + v.key}>{v.value === null ? '—' : formatLayerValue(v.value, o.format)}</span>
                                </p>
                            ))}
                        </div>;
                    })}
                </>
            )}
        </aside>
    );
}
