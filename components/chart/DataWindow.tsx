'use client';

import { useTranslations } from 'next-intl';
import InfoTip from '@/components/ui/info-tip';
import { useLayerName } from '@/components/chart/LayersMenu';
import { formatLayerValue, layerValuesAt, type LayerOut } from '@/lib/chart/layers';
import type { LayerSetting } from '@/lib/chart/watch-layout';

export type DataWindowPoint = { open: number | null; high: number | null; low: number | null; close: number; line: number | null; volume?: number | null };

const n2 = (v: number | null) => v === null ? '—' : (v >= 1000 ? v.toFixed(0) : v.toFixed(2));

// R79: a column at the chart's right with the crosshair day's open, high, low, close, volume and every layer's value
// (name, parameters, value: the same numbers lib/chart/indicators.ts gives for that day). Off, it takes no room.
export default function DataWindow({ time, point, outs, settings, lineLabel }: { time: string | null; point: DataWindowPoint | null; outs: LayerOut[]; settings: LayerSetting[]; lineLabel: string }) {
    const t = useTranslations('Watch.dataWindow');
    const name = useLayerName();
    const byUid = new Map(settings.map((s) => [s.uid, s]));
    return (
        <aside className="w-52 flex-none self-stretch rounded-md border border-line p-2 text-[11.5px] tabular-nums" aria-label={t('title')} data-data-window>
            <p className="mb-1 flex items-center gap-1 font-semibold">{t('title')}<InfoTip label={t('title')} guide="watch-tools">{t('info')}</InfoTip></p>
            {!time || !point ? <p className="text-faint">{t('hint')}</p> : (
                <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
                    <dt className="col-span-2 mono text-muted-foreground" data-dw-time>{time}</dt>
                    <dt className="text-faint">{t('open')}</dt><dd className="text-end" data-dw="open">{n2(point.open)}</dd>
                    <dt className="text-faint">{t('high')}</dt><dd className="text-end" data-dw="high">{n2(point.high)}</dd>
                    <dt className="text-faint">{t('low')}</dt><dd className="text-end" data-dw="low">{n2(point.low)}</dd>
                    <dt className="text-faint">{t('close')}</dt><dd className="text-end" data-dw="close">{n2(point.close)}</dd>
                    {typeof point.volume === 'number' && point.volume > 0 && <><dt className="text-faint">{t('volume')}</dt><dd className="text-end" data-dw="volume">{formatLayerValue(point.volume, 'vol')}</dd></>}
                    {point.line !== null && <><dt className="truncate text-faint" title={lineLabel}>{t('line')}</dt><dd className="text-end" data-dw="line">{n2(point.line)}</dd></>}
                    {outs.map((o) => {
                        const s = byUid.get(o.uid);
                        if (!s || o.profile) return null;
                        const vals = layerValuesAt(o, time);
                        return (
                            <div key={o.uid} className="col-span-2 mt-1 border-t border-line pt-1" data-dw-layer={o.uid}>
                                <p className="truncate text-muted-foreground">{name(s)}</p>
                                {vals.map((v) => (
                                    <p key={v.key} className="flex justify-between gap-2"><span className="text-faint">{vals.length > 1 ? v.key : ''}</span><span data-dw-value={`${o.uid}:${v.key}`}>{v.value === null ? '—' : formatLayerValue(v.value, o.format)}</span></p>
                                ))}
                            </div>
                        );
                    })}
                </dl>
            )}
        </aside>
    );
}
