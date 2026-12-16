'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import InfoTip from '@/components/ui/info-tip';
import type { IndPoint } from '@/lib/chart/indicators';
import type { Basis } from '@/lib/chart/spec';
import { seasonality } from '@/lib/chart/seasonality';
import { cn } from '@/lib/utils';

const BAR_HEIGHT = 180;
const pct = (x: number) => `${x >= 0 ? '' : '−'}${Math.abs(x * 100).toFixed(1)}%`;

// R75: under the gallery, each calendar month's mean return as a bar and a table of mean, median and up-years over
// all stored history, on the line shown. For reference only, never for timing (the (i) says so). Fewer than five
// years of whole months: no chart, one line why (B280).
export default function SeasonalityCard({ symbol, points, basis, lineLabel }: { symbol: string; points: readonly IndPoint[]; basis: Basis; lineLabel: string }) {
    const t = useTranslations('Watch.season');
    const res = useMemo(() => seasonality(points, basis), [points, basis]);
    const title = (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
            <span className="font-semibold">{t('title', { symbol })}</span>
            {res.ok && <span className="text-[12px] text-muted-foreground" data-season-span>{t('span', { from: res.data.from, to: res.data.to, n: Math.round(res.data.samples / 12) })}</span>}
            <span className="text-[12px] text-faint">{lineLabel}</span>
            <InfoTip label={t('titleShort')} guide="watch-gallery">{t('info')}</InfoTip>
        </p>
    );
    if (!res.ok) {
        return (
            <section className="flex flex-col gap-2 rounded-lg border border-line p-3" data-seasonality="short">
                {title}
                <p className="text-[13px] text-muted-foreground" data-season-short>{t('short', { min: 5, years: res.years })}</p>
            </section>
        );
    }
    const months = res.data.months;
    const top = Math.max(0, ...months.map((m) => m.mean));
    const bottom = Math.max(0, ...months.map((m) => -m.mean));
    const span = top + bottom || 1;
    const zero = (top / span) * BAR_HEIGHT;
    return (
        <section className="flex flex-col gap-2 rounded-lg border border-line p-3" data-seasonality="ok">
            {title}
            <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <div>
                    <div className="relative flex items-stretch gap-1" style={{ height: BAR_HEIGHT }} role="img" aria-label={t('chartLabel', { symbol })}>
                        <div className="pointer-events-none absolute inset-x-0 border-t border-line-strong" style={{ top: zero }} aria-hidden />
                        {months.map((m) => {
                            const h = (Math.abs(m.mean) / span) * BAR_HEIGHT;
                            return (
                                <div key={m.month} className="relative flex-1" title={`${t('month', { m: m.month })} ${pct(m.mean)}`} data-season-bar={m.month}>
                                    <div className={cn('absolute inset-x-0 rounded-[2px]', m.mean >= 0 ? 'bg-up' : 'bg-down')}
                                        style={m.mean >= 0 ? { top: zero - h, height: h } : { top: zero, height: h }} />
                                </div>
                            );
                        })}
                    </div>
                    <div className="mt-1 flex gap-1 text-center text-[11px] text-muted-foreground">
                        {months.map((m) => <span key={m.month} className="flex-1">{t('monthShort', { m: m.month })}</span>)}
                    </div>
                    <p className="mt-2 text-[12px] text-muted-foreground">{t('note')}</p>
                </div>
                <table className="w-full text-[12px] tabular-nums" data-season-table>
                    <thead className="text-muted-foreground">
                        <tr><th className="py-1 text-start font-normal">{t('monthCol')}</th><th className="text-end font-normal">{t('mean')}</th><th className="text-end font-normal">{t('median')}</th><th className="text-end font-normal">{t('up')}</th></tr>
                    </thead>
                    <tbody>
                        {months.map((m) => (
                            <tr key={m.month} className="border-t border-line" data-season-row={m.month}>
                                <td className="py-1">{t('month', { m: m.month })}</td>
                                <td className={cn('text-end', m.mean >= 0 ? 'text-up' : 'text-down')} data-season-mean>{pct(m.mean)}</td>
                                <td className="text-end" data-season-median>{pct(m.median)}</td>
                                <td className="text-end" data-season-up>{`${m.up}/${m.n}`}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </section>
    );
}
