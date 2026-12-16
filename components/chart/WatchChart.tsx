'use client';

import InfoTip from '@/components/ui/info-tip';
import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useLocale, useTranslations } from 'next-intl';
import { X } from 'lucide-react';
import ChartBoundary from '@/components/chart/ChartBoundary';
import {
    INTERVALS, MAX_COMPARE, WATCH_RANGES, compareSpec, compareWindows, defaultInterval, watchSpec, type Basis, type WatchRange,
} from '@/lib/chart/spec';
import { periodStats, type PeriodStats } from '@/lib/chart/stats';
import type { Interval } from '@/lib/chart/series';
import type { WatchData } from '@/lib/chart/store';
import { cn } from '@/lib/utils';
import { getWatchData } from '@/lib/background/client';

export const WATCH_HEIGHT = 420;

const PriceChart = dynamic(() => import('@/components/chart/PriceChart'), {
    ssr: false,
    loading: () => <div style={{ height: WATCH_HEIGHT }} className="animate-pulse rounded-lg bg-hover/60" aria-busy="true" />,
});
const IntradayChart = dynamic(() => import('@/components/chart/IntradayChart'), {
    ssr: false,
    loading: () => <div style={{ height: WATCH_HEIGHT }} className="animate-pulse rounded-lg bg-hover/60" aria-busy="true" />,
});

type Range = WatchRange | '1d';
const RANGES: Range[] = ['1d', ...WATCH_RANGES];
const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;

function Group<T extends string>({ label, items, value, onChange, text, disabled }: { label: string; items: readonly T[]; value: T | null; onChange: (v: T) => void; text: (v: T) => string; disabled?: boolean }) {
    return (
        <div className="flex flex-wrap gap-1" role="group" aria-label={label}>
            {items.map((v) => (
                <button key={v} type="button" onClick={() => onChange(v)} aria-pressed={value === v} disabled={disabled}
                    className={cn('btn h-7 px-2', value === v ? 'btn-primary' : 'btn-ghost')}>{text(v)}</button>
            ))}
        </div>
    );
}

const signed = (x: number, digits = 1) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x * 100).toFixed(digits)}%`;

function StatsTable({ rows, w }: { rows: PeriodStats[]; w: number }) {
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

// R29/R30: the watch chart. Long spans, several line types, up to four symbols compared as after-tax total return
// from 0%, the period table, and a one-day IEX view. Nothing from the plan: no buys, average cost, order price,
// order link or normal range. Deep in time span and dimensions, not in frequency: no alerts, indicators or drawing.
export default function WatchChart({ data, peers = [], holdings }: { data: WatchData; peers?: WatchData[]; holdings?: ReactNode }) {
    const t = useTranslations('Chart');
    const locale = useLocale();
    const [tab, setTab] = useState<'chart' | 'holdings'>('chart');
    const [range, setRangeState] = useState<Range>('1y');
    const [interval, setIntervalKind] = useState<Interval>(defaultInterval('1y'));
    const [line, setLine] = useState<Basis>('post');
    const [candles, setCandles] = useState(false);
    const [compare, setCompare] = useState<WatchData[]>(() => peers.filter((p) => p.symbol !== data.symbol).slice(0, MAX_COMPARE - 1));
    const [input, setInput] = useState('');
    const [note, setNote] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const w = Math.round(data.withholding * 100);
    // R47: ex-dates the ledger paid on use what was actually kept; the legend says how many
    const postLabel = data.keptCount > 0 ? t('trPostLedger', { n: data.keptCount, w }) : t('trPost', { w });
    const comparing = compare.length > 0;
    const setRange = (r: Range) => { setRangeState(r); if (r !== '1d') setIntervalKind(defaultInterval(r)); };
    const span: WatchRange = range === '1d' ? '1m' : range;

    const spec = useMemo(() => {
        if (comparing) return compareSpec([data, ...compare], { range: span, interval });
        return watchSpec(data, {
            range: span, interval, line, candles,
            labels: {
                trPost: postLabel, trPre: t('trPre'), price: t('price'), dividend: t('dividend'),
                split: (r) => t('split', { ratio: r }), event: (type) => t(`events.${type as 'lockup_expiry'}`), earnings: t('earnings'),
            },
        });
    }, [data, compare, comparing, span, interval, line, candles, t, postLabel]);

    // The period table: the same windows as the chart (a common first day when comparing)
    const stats = useMemo(() => {
        const all = [data, ...compare];
        return compareWindows(all, span)
            .map(({ symbol, window }) => {
                const d = all.find((x) => x.symbol === symbol)!;
                return periodStats(symbol, window, d.dividends, d.withholding, d.splits);
            })
            .filter((s): s is PeriodStats => s !== null);
    }, [data, compare, span]);

    const addCompare = async (e: FormEvent) => {
        e.preventDefault();
        const s = input.trim().toUpperCase();
        setNote(null);
        if (!SYMBOL.test(s) || s === data.symbol || compare.some((c) => c.symbol === s)) return setInput('');
        if (compare.length >= MAX_COMPARE - 1) return setNote(t('compare.max', { n: MAX_COMPARE }));
        setBusy(true);
        try {
            const got = await getWatchData(s);
            if (got) setCompare((c) => [...c, got].slice(0, MAX_COMPARE - 1));
            else setNote(t('compare.failed', { symbol: s }));
        } catch {
            setNote(t('compare.failed', { symbol: s }));
        } finally {
            setBusy(false);
            setInput('');
        }
    };

    const empty = <div style={{ height: WATCH_HEIGHT }} className="grid place-items-center text-[13px] text-faint">{t('loadFailed')}</div>;
    const lineText = (b: Basis) => (b === 'post' ? t('basisPost') : b === 'pre' ? t('basisPre') : t('price'));
    const intraday = range === '1d';

    return (
        <div className="flex flex-col gap-2 p-3" data-chart="watch">
            {holdings && (
                <div className="flex gap-1 text-[12px]" role="tablist">
                    {(['chart', 'holdings'] as const).map((k) => (
                        <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                            className={cn('btn h-7 px-2', tab === k ? 'btn-primary' : 'btn-ghost')}>{k === 'chart' ? t('tabChart') : t('tabHoldings')}</button>
                    ))}
                </div>
            )}
            {tab === 'holdings' && holdings ? <div data-tab="holdings">{holdings}</div> : (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                        <Group label={t('rangeLabel')} items={RANGES} value={range} onChange={setRange} text={(r) => t(`ranges.${r}`)} />
                        <Group label={t('intervalLabel')} items={INTERVALS} value={intraday ? null : interval} onChange={setIntervalKind} text={(i) => t(`intervals.${i}`)} disabled={intraday} />
                    </div>
                    {!intraday && (
                        <div className="flex flex-wrap items-center gap-2 text-[12px]">
                            <Group label={t('lineLabel')} items={['post', 'pre', 'price'] as const} value={comparing ? 'post' : line} onChange={setLine} text={lineText} disabled={comparing} />
                            <button type="button" onClick={() => setCandles((c) => !c)} aria-pressed={candles && line === 'price' && !comparing} disabled={line !== 'price' || comparing}
                                title={line !== 'price' ? t('candlesHint') : undefined}
                                className={cn('btn h-7 px-2', candles && line === 'price' && !comparing ? 'btn-primary' : 'btn-ghost')}>{t('candles')}</button>
                            <form onSubmit={addCompare} className="ms-auto flex items-center gap-1">
                                <input value={input} onChange={(e) => setInput(e.target.value)} maxLength={10} aria-label={t('compare.add')}
                                    placeholder={t('compare.placeholder')} className="h-7 w-28 rounded-md border border-input bg-transparent px-2 uppercase" />
                                <button type="submit" className="btn btn-ghost h-7 px-2" disabled={busy}>{t('compare.add')}</button>
                            </form>
                        </div>
                    )}
                    {!intraday && comparing && (
                        <ul className="flex flex-wrap items-center gap-1.5 text-[12px]" data-compare>
                            <li className="mono pill h-6 px-2">{data.symbol}</li>
                            {compare.map((c) => (
                                <li key={c.symbol} className="mono pill h-6 gap-1 px-2">
                                    {c.symbol}
                                    <button type="button" aria-label={t('compare.remove', { symbol: c.symbol })} onClick={() => setCompare((x) => x.filter((y) => y.symbol !== c.symbol))}><X className="size-3" /></button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {note && <p className="text-[12px] text-warn">{note}</p>}
                    {intraday ? <IntradayChart symbol={data.symbol} points={data.points} /> : (
                        <>
                            <p className="text-[12px] text-faint">{comparing ? t('compare.note', { w }) : line === 'post' ? postLabel : line === 'pre' ? t('trPre') : t('price')}</p>
                            <ChartBoundary fallback={empty}>
                                <PriceChart spec={spec} height={WATCH_HEIGHT} locale={locale} />
                            </ChartBoundary>
                            <StatsTable rows={stats} w={w} />
                        </>
                    )}
                    <p className="text-end text-[12px] text-faint" data-source>{data.stale ? t('sourceStale', { date: data.lastDate }) : t('source', { date: data.lastDate })}</p>
                </>
            )}
        </div>
    );
}
