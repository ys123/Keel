'use client';

import InfoTip from '@/components/ui/info-tip';
import { useTranslations } from 'next-intl';
import type { PeriodStats } from '@/lib/chart/stats';

// R29/R30: the period table under the watch chart (total return, annualized, max drawdown, volatility, distribution
// rate), one row per symbol over the chart's window.
export const signed = (x: number, digits = 1) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x * 100).toFixed(digits)}%`;

export default function StatsTable({ rows, w }: { rows: PeriodStats[]; w: number }) {
    const t = useTranslations('Chart');
    if (!rows.length) return null;
    return (
        <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-[12.5px] tabular-nums" data-stats>
                <thead className="whitespace-nowrap text-[12px] text-faint">
                    <tr>
                        <th className="px-2 py-1.5 text-start font-medium">{t('stats.symbol')}</th>
                        <th className="px-2 py-1.5 text-end font-medium">{t('stats.total')}</th>
                        <th className="px-2 py-1.5 text-end font-medium">{t('stats.annualized')}</th>
                        <th className="px-2 py-1.5 text-end font-medium">{t('stats.maxDd')}</th>
                        <th className="px-2 py-1.5 text-end font-medium">{t('stats.vol')}</th>
                        <th className="px-2 py-1.5 text-end font-medium">{t('stats.dist')}</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r) => (
                        <tr key={r.symbol} className="border-t border-line">
                            <td className="mono px-2 py-1.5">{r.symbol}</td>
                            <td className="px-2 py-1.5 text-end">{signed(r.totalReturn)}</td>
                            <td className="px-2 py-1.5 text-end">{r.annualized === null ? '—' : signed(r.annualized)}</td>
                            <td className="px-2 py-1.5 text-end">
                                {r.maxDrawdown ? <>{signed(r.maxDrawdown.value)}<span className="block text-[11px] text-faint">{t('stats.ddDates', { peak: r.maxDrawdown.peak, trough: r.maxDrawdown.trough })}</span></> : '—'}
                            </td>
                            <td className="px-2 py-1.5 text-end">{r.volatility === null ? '—' : `${(r.volatility * 100).toFixed(1)}%`}</td>
                            <td className="px-2 py-1.5 text-end">{r.distYield === null ? '—' : `${(r.distYield * 100).toFixed(1)}%`}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <p className="flex items-center gap-1 pt-1 text-[11.5px] text-faint">
                <span className="num">{rows[0].from} – {rows[0].to}</span>
                <InfoTip label={t('stats.label')} guide="total-return">{t('stats.note', { w, from: rows[0].from, to: rows[0].to })}</InfoTip>
            </p>
        </div>
    );
}

