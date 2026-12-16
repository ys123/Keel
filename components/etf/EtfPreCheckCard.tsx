'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import InfoTip, { TipText } from '@/components/ui/info-tip';
import type { DrawdownRows, EtfPreCheck } from '@/lib/etf-check';
import { getEtfPreCheck } from '@/lib/background/client';

const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? '—' : `${x.toFixed(d)}%`);
const signed = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? '—' : `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}%`);
const usd = (x: number | null, d = 4) => (x === null ? '—' : `$${x.toFixed(d)}`);
const big = (x: number | null) => (x === null ? '—' : x >= 1e9 ? `$${(x / 1e9).toFixed(2)}B` : `$${(x / 1e6).toFixed(0)}M`);

// R57: the facts to read before an ETF joins the basket. No score, no rating, no "buy" or "don't"; saving is never
// blocked and the cooling-off period is unchanged. Numbers: lib/etf-check.ts.
export function EtfPreCheckView({ check }: { check: EtfPreCheck }) {
    const t = useTranslations('EtfPreCheck');
    const ddRow = (label: string, rows: DrawdownRows | null) => rows && (
        <tr className="border-t border-line" key={label}>
            <td className="py-1.5 pe-3 font-semibold">{label}{rows.short && rows.all && <span className="ms-1.5 text-[11px] font-normal text-faint">{t('shortHistory', { years: rows.all.years.toFixed(1) })}</span>}</td>
            <td className="py-1.5 pe-3 text-end">{signed(rows.lastYear?.maxDrawdownPct ?? null)}</td>
            <td className="py-1.5 pe-3 text-end">{signed(rows.all?.maxDrawdownPct ?? null)}</td>
            <td className="py-1.5 text-end">{rows.all ? t(rows.all.longestRecovered ? 'days' : 'daysOngoing', { days: rows.all.longestDays }) : '—'}</td>
        </tr>
    );
    const d = check.distributions;
    return (
        <div className="flex flex-col gap-3 text-[13px] tabular-nums" data-etf-precheck={check.symbol}>
            <div className="flex items-center gap-1.5 font-semibold">
                {t('title', { symbol: check.symbol })}
                <InfoTip label={t('title', { symbol: check.symbol })} guide="etf-precheck">
                    <TipText>{t('info')}</TipText>
                    <TipText>{t('infoData', { rate: Math.round(check.withholding * 100) })}</TipText>
                </InfoTip>
            </div>
            <p className="text-[12px] text-faint">{t('factsOnly')}</p>

            <section data-precheck="overlap">
                <h4 className="mb-1 text-[12px] font-semibold text-faint">{t('overlapTitle')}</h4>
                {!check.overlap ? <p className="text-faint">{t('noHoldings')}</p> : (
                    <>
                        <p>{check.overlap.map((o) => t('overlapWith', { symbol: o.symbol, pct: o.overlapPct === null ? t('noHoldingsShort') : pct(o.overlapPct) })).join(' · ')}</p>
                        {check.common.length > 0 && (
                            <p className="text-[12px] text-faint">{t('commonList')} {check.common.map((c) => `${c.symbol ?? c.name} ${pct(c.common, 2)}`).join(' / ')}</p>
                        )}
                    </>
                )}
            </section>

            <section data-precheck="drawdown">
                <h4 className="mb-1 text-[12px] font-semibold text-faint">{t('drawdownTitle')}</h4>
                {!check.drawdown ? <p className="text-faint">{t('noBars')}</p> : (
                    <table className="w-full">
                        <thead className="whitespace-nowrap text-[12px] text-faint"><tr><th className="pe-3 text-start font-medium" /><th className="pe-3 text-end font-medium">{t('lastYear')}</th><th className="pe-3 text-end font-medium">{t('allHistory')}</th><th className="text-end font-medium">{t('longest')}</th></tr></thead>
                        <tbody>
                            {ddRow(check.symbol, check.drawdown)}
                            {check.reference && ddRow(t('sameWindow', { symbol: check.reference }), check.referenceDrawdown)}
                        </tbody>
                    </table>
                )}
            </section>

            <section data-precheck="distributions">
                <h4 className="mb-1 text-[12px] font-semibold text-faint">{t('distTitle')}</h4>
                {!d || d.payments === 0 ? <p className="text-faint">{t('noDist')}</p> : (
                    <>
                        <p>{t('distLine', { paid: d.paidMonths, months: d.months, frequency: t(`frequency.${d.frequency}`), min: usd(d.min), max: usd(d.max), median: usd(d.median) })}</p>
                        <p>{t('distLine2', { cv: d.cv === null ? '—' : d.cv.toFixed(2), last: usd(d.last12, 2), prev: usd(d.prev12, 2), yoy: signed(d.yoyPct) })}</p>
                    </>
                )}
            </section>

            <section data-precheck="cost">
                <h4 className="mb-1 text-[12px] font-semibold text-faint">{t('costTitle')}</h4>
                <p>{t('costLine', { expense: check.expenseRatio === null ? '—' : `${check.expenseRatio.toFixed(2)}%`, assets: big(check.netAssets) })}</p>
            </section>
            {check.asOf && <p className="text-[11.5px] text-faint">{t('asOf', { date: check.asOf })}</p>}
        </div>
    );
}

/** Loads the check on the client (Profile's policy form, before saving). */
export default function EtfPreCheckCard({ symbol, initial = null }: { symbol: string; initial?: EtfPreCheck | null }) {
    const t = useTranslations('EtfPreCheck');
    const [check, setCheck] = useState<EtfPreCheck | null | 'loading' | 'failed'>(initial ?? 'loading');
    useEffect(() => {
        if (initial) return;
        let live = true;
        getEtfPreCheck(symbol).then((c) => live && setCheck(c ?? 'failed')).catch(() => live && setCheck('failed'));
        return () => { live = false; };
    }, [symbol, initial]);
    return (
        <div className="rounded-md border border-line p-3">
            {check === 'loading' ? <p className="text-faint">{t('loading', { symbol })}</p>
                : check === 'failed' || !check ? <p className="text-faint">{t('failed', { symbol })}</p>
                    : <EtfPreCheckView check={check} />}
        </div>
    );
}

/** A folded card that loads only when opened (a non-basket ETF's stock page, watch view). */
export function EtfPreCheckDetails({ symbol }: { symbol: string }) {
    const t = useTranslations('EtfPreCheck');
    const [open, setOpen] = useState(false);
    return (
        <details className="card p-3.5" data-etf-precheck-details onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
            <summary className="cursor-pointer text-[13px] font-semibold">{t('summary', { symbol })}</summary>
            {open && <div className="mt-3"><EtfPreCheckCard symbol={symbol} /></div>}
        </details>
    );
}
