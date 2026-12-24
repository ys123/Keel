'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ranges, watchHref, type Period, type Holding } from '@/lib/overview/holding';
import { saveOverviewRange } from '@/lib/actions/overview.actions';

const pct = (n: number | null) => n === null ? '—' : (100 * n).toFixed(1) + '%';

function MiniChart({ data }: { data: NonNullable<Holding['series'][Period]> }) {
    const t = useTranslations('Dashboard');
    const values = data.line.map(p => p[0]);
    const max = Math.max(0, ...values);
    const min = Math.min(0, ...values);
    const y = (v: number) => 4 + (max - v) * 96 / (max - min || 1);
    const x = (i: number) => values.length === 1 ? 0 : 300 * i / (values.length - 1);
    const line = values.map((v, i) => x(i) + ',' + y(v)).join(' ');
    const dd = data.line.map((p, i) => x(i) + ',' + Math.min(40, -100 * p[1])).join(' ');
    return <>
        <svg viewBox="0 0 300 104" className="my-3 w-full" aria-hidden>
            <path stroke="currentColor" opacity=".5" strokeDasharray="3 4" d={`M0 ${y(0)}H300`} />
            {[true, false].map(up => <g key={String(up)} style={{ clipPath: up ? `inset(0 0 ${104-y(0)}px)` : `inset(${y(0)}px 0 0)` }} color={up ? 'var(--up)' : 'var(--down)'}>
                <polygon points={`0,${y(0)} ${line} 300,${y(0)}`} fill="currentColor" opacity=".13" />
                <polyline points={line} fill="none" stroke="currentColor" strokeWidth="1.5" />
            </g>)}
        </svg>
        <div className="flex justify-between"><span>{t('dd')} · 0 / −40%</span><span>{t('worst')} <b className="text-down">{pct(data.worst)}</b></span></div>
        <svg viewBox="0 0 300 41" className="mt-1 w-full" data-floor="-40" aria-hidden>
            <polygon points={`0,0 ${dd} 300,0`} fill="var(--down)" opacity=".2" />
            <polyline points={dd} fill="none" stroke="var(--down)" />
        </svg>
        {data.worst < -.4 && <span className="text-down" data-clipped>↓ {t('cut')}</span>}
    </>;
}

export default function Holdings({ cards, initial }: { cards: Holding[]; initial: Period }) {
    const t = useTranslations('Dashboard');
    const [range, setRange] = useState(initial);
    if (!cards.length) return <p className="text-sm text-faint">{t('noHoldings')}</p>;
    return <section data-holdings>
        <header className="mb-3 flex flex-wrap items-center gap-3">
            <h2 className="mr-auto font-semibold">{t('holdings')}</h2>
            <div className="card flex p-0.5">{ranges.map(r => <button key={r} aria-pressed={range === r}
                className="rounded-md px-2.5 py-1 text-[12px] text-faint aria-pressed:bg-hover aria-pressed:text-foreground"
                onClick={() => { setRange(r); void saveOverviewRange(r); }}>{t(r)}</button>)}</div>
            <Link prefetch={false} className="text-sm text-brand-ink" href={watchHref(cards[0].symbol, range)}>{t('deeper')}</Link>
        </header>
        <div className="grid gap-3 min-[900px]:grid-cols-3">
            {cards.map(c => {
                const d = c.series[range];
                return <Link key={c.symbol} data-holding={c.symbol} href={watchHref(c.symbol, range)} prefetch={false}
                    className="card flex min-w-0 flex-col gap-1 p-4 text-[13px] text-faint hover:border-brand">
                    <div className="flex flex-wrap items-center gap-2">
                        <b className="text-base text-foreground">{c.symbol}</b>{c.fund ? 'ETF' : t('stock')}
                        {d && <b className={`num ml-auto text-xl ${d.gain < 0 ? 'text-down' : 'text-up'}`}>{d.gain > 0 && '+'}{pct(d.gain)}</b>}
                    </div>
                    <div className="flex flex-wrap justify-between gap-1">
                        <span>{t('return')} · {t(range)}</span>
                        {d && <span className={d.drawdown < -.1 ? 'text-down' : ''}>{t('below')} {pct(d.drawdown)}</span>}
                    </div>
                    {d ? <MiniChart data={d} /> : <div className="py-12 text-center">{t('noBars')}</div>}
                    <div className="mt-auto space-y-2 pt-3">
                        <div className="flex justify-between gap-2"><span>{t('portfolioWeight')}</span><b>{pct(c.weight)}</b></div>
                        {c.target === null ? <p>{t('outsidePlan')}</p> : <div>
                            <div className="flex flex-wrap justify-between gap-1"><span>{t('basketWeight')} {pct(c.basketWeight ?? null)}</span><span>{t('target')} {pct(c.target)}</span></div>
                            {c.basketWeight != null && <div className="relative my-2 h-1.5 rounded bg-hover">
                                <div className="h-full rounded bg-brand" style={{ width: pct(c.basketWeight) }} />
                                <i className="absolute -top-1 h-3.5 w-px bg-foreground" style={{ left: pct(c.target) }} />
                            </div>}
                        </div>}
                    </div>
                </Link>;
            })}
        </div>
    </section>;
}
