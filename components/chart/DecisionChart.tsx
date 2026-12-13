'use client';

import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import ChartBoundary from '@/components/chart/ChartBoundary';
import { DECISION_RANGES, decisionSpec, heldSince, snapper, type DecisionRange } from '@/lib/chart/spec';
import { limitsFor, readCardLimits } from '@/lib/chart/card-limits';
import { nowInNewYork } from '@/lib/nyse-calendar';
import type { ChartData } from '@/lib/chart/store';
import type { BaseRates } from '@/lib/base-rates';
import { cn } from '@/lib/utils';

export const CHART_HEIGHT = 420;

const PriceChart = dynamic(() => import('@/components/chart/PriceChart'), {
    ssr: false,
    loading: () => <div style={{ height: CHART_HEIGHT }} className="animate-pulse rounded-lg bg-hover/60" aria-busy="true" />,
});

const usd = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (x: number) => `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;

// R28: the decision chart on a stock page, for a symbol in the plan. Weekly, since held by default; the after-tax
// total return as the main line, the price as a thin line, the user's buys, average cost and this week's limit from
// the order card. The shaded range after the last close is last year's 90% four-week range, not a forecast.
export default function DecisionChart({ data, stockLimit, rates }: { data: ChartData; stockLimit: number | null; rates: BaseRates | null }) {
    const t = useTranslations('Chart');
    const tc = useTranslations('Calculator');
    const locale = useLocale();
    const [range, setRange] = useState<DecisionRange>('held');
    const [basis, setBasis] = useState<'post' | 'pre'>('post');
    // An ETF's limit comes from the order card in this browser; a stock's from the server (same function as its card)
    const [cardLimits, setCardLimits] = useState<number[]>([]);
    useEffect(() => { setCardLimits(limitsFor(readCardLimits(), data.symbol, nowInNewYork().date)); }, [data.symbol]);
    const limits = useMemo(() => (stockLimit !== null ? [stockLimit] : cardLimits), [stockLimit, cardLimits]);
    const w = Math.round(data.withholding * 100);
    // R47: ex-dates the ledger paid on use what was actually kept; the legend says how many
    const postLabel = data.keptCount > 0 ? t('trPostLedger', { n: data.keptCount, w }) : t('trPost', { w });

    const spec = useMemo(() => decisionSpec(data, {
        range, basis, limits,
        labels: {
            trPost: postLabel, trPre: t('trPre'), price: t('price'), avgCost: t('avgCost'),
            limit: (i, n) => (n > 1 ? t('limitLeg', { leg: i }) : t('limit')),
            buy: (n) => t('buys', { n }), dividend: t('dividend'), split: (r) => t('split', { ratio: r }),
            event: (type) => t(`events.${type as 'lockup_expiry'}`), earnings: t('earnings'),
        },
    }), [data, range, basis, limits, t, postLabel]);

    // Hovering a week with buys lists them: date, shares, price, account
    const details = useMemo(() => {
        const dates = spec.lines[0]?.data.map((p) => p.time) ?? [];
        const snap = snapper(dates, spec.interval);
        const out: Record<string, string[]> = {};
        for (const f of data.fills) {
            const key = snap(f.date);
            if (key) (out[key] ??= []).push(t('buyDetail', { date: f.date, qty: +f.qty.toFixed(4), price: f.price.toFixed(2), account: f.account === 'ibkr' ? 'IBKR' : 'Schwab' }));
        }
        return out;
    }, [spec, data.fills, t]);

    const since = heldSince(data.points, data.fills[0]?.date ?? null);
    const empty = <div style={{ height: CHART_HEIGHT }} className="grid place-items-center text-[13px] text-faint">{t('loadFailed')}</div>;
    const rateLine = rates && rates.touch21 !== null && rates.medianMae21 !== null
        ? rates.estimate
            ? tc('baseRatesEstimated', { symbol: data.symbol, reference: rates.estimate.reference, k: rates.estimate.k.toFixed(1), sessions: rates.estimate.sessions, years: Math.max(1, Math.round(rates.n / 252)), touch21: `${(rates.touch21 * 100).toFixed(0)}%`, mae21: `${(rates.medianMae21 * 100).toFixed(1)}%` })
            : tc('baseRates', { symbol: data.symbol, years: Math.max(1, Math.round(rates.n / 252)), touch21: `${(rates.touch21 * 100).toFixed(0)}%`, mae21: `${(rates.medianMae21 * 100).toFixed(1)}%` })
        : null;

    return (
        <div className="flex flex-col gap-2 p-3" data-chart="decision">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <div className="flex gap-1" role="group" aria-label={t('rangeLabel')}>
                    {DECISION_RANGES.map((r) => (
                        <button key={r} type="button" onClick={() => setRange(r)} aria-pressed={range === r}
                            className={cn('btn h-7 px-2', range === r ? 'btn-primary' : 'btn-ghost')}>{t(`ranges.${r}`)}</button>
                    ))}
                </div>
                <div className="flex gap-1" role="group" aria-label={t('basisLabel')}>
                    {(['post', 'pre'] as const).map((b) => (
                        <button key={b} type="button" onClick={() => setBasis(b)} aria-pressed={basis === b}
                            className={cn('btn h-7 px-2', basis === b ? 'btn-primary' : 'btn-ghost')}>{b === 'post' ? t('basisPost') : t('basisPre')}</button>
                    ))}
                </div>
            </div>
            <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-faint" aria-label={t('legend')}>
                <li><span className="me-1 inline-block h-0.5 w-4 align-middle" style={{ background: basis === 'post' ? '#5fd3be' : '#8fb4e8' }} />{basis === 'post' ? postLabel : t('trPre')}</li>
                <li><span className="me-1 inline-block h-px w-4 align-middle" style={{ background: '#d8d4ca' }} />{t('price')}</li>
                {data.avgCost && <li>{t('avgCostAt', { price: data.avgCost.toFixed(2) })}</li>}
                {limits.length > 0 && <li data-limit>{t('limitAt', { prices: limits.map((l) => `$${l.toFixed(2)}`).join(' / ') })}</li>}
            </ul>
            <ChartBoundary fallback={empty}>
                <PriceChart spec={spec} height={CHART_HEIGHT} locale={locale} details={details} />
            </ChartBoundary>
            <div className="flex flex-col gap-1 text-[12px] text-faint">
                {spec.band && <p data-band>{spec.band.estimated ? t('bandEstimated') : t('band')}</p>}
                {rateLine && <p>{rateLine}</p>}
                {since && (
                    <p className="num" data-held>{t('heldSince', { date: since.from, price: pct(since.price), tr: pct(since.trPost), basis: data.keptCount > 0 ? t('basisLedger', { n: data.keptCount, w }) : t('basisAssumed', { w }), dist: usd(data.distributionsNetCents) })}</p>
                )}
                {data.withholdingCheck && (
                    <p className="text-warn" data-withholding-check>
                        {t('withholdingCheck', { symbol: data.symbol, actual: (data.withholdingCheck.actual * 100).toFixed(0), setting: w })}{' '}
                        <Link href="/profile?tab=plan#withholding" className="underline">{t('withholdingLink')}</Link>
                    </p>
                )}
                <p className="text-end" data-source>{data.stale ? t('sourceStale', { date: data.lastDate }) : t('source', { date: data.lastDate })}</p>
            </div>
        </div>
    );
}
