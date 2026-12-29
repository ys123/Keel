'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useLocale, useTranslations, useTimeZone } from 'next-intl';
import { ChevronLeft, ChevronRight, Loader2, Search } from 'lucide-react';
import type { BarFilter, StoredSymbolsPage, SymbolDataStatus } from '@/lib/market/stored-symbols';
import type { StoreOrigin } from '@/database/models/market-bar-status.model';
import { listStoredSymbols } from '@/lib/background/client';
import { whenFormat } from '@/lib/display-time';

// R62: Profile → data sources → stored daily bars. Category counts (each one a filter), a search box, filter pills and a
// table of 20 rows a page, problems first. The first page comes with the page; the rest through listStoredSymbols.

const PILLS: readonly BarFilter[] = ['all', 'held', 'basket', 'watchlist', 'viewed', 'paused', 'problems'];
const STATS: readonly BarFilter[] = ['held', 'basket', 'watchlist', 'viewed', 'paused', 'problems'];

export default function StoredSymbolsTable({ initial, plan, cap }: { initial: StoredSymbolsPage; plan: 'starter' | 'power'; cap: number }) {
    const t = useTranslations('BrokerConnectionCard');
    const tb = useTranslations('BrokerConnectionCard.bars');
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const [data, setData] = useState(initial);
    const [q, setQ] = useState(initial.q);
    const [failed, setFailed] = useState(false);
    const [pending, start] = useTransition();
    const seq = useRef(0);
    const typed = useRef(false);

    const load = (next: { q?: string; filter?: BarFilter; page?: number }) => {
        const id = ++seq.current;
        const query = { q: next.q ?? data.q, filter: next.filter ?? data.filter, page: next.page ?? 1 };
        start(async () => {
            const r = await listStoredSymbols(query).catch(() => null);
            if (id !== seq.current) return; // a newer request is on its way
            if (r?.ok) { setData(r.page); setFailed(false); } else setFailed(true);
        });
    };

    // Search after a pause in typing
    useEffect(() => {
        if (!typed.current) return;
        const timer = setTimeout(() => load({ q, page: 1 }), 250);
        return () => clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [q]);

    const when = (iso: string) => new Date(iso).toLocaleString(locale, whenFormat(timeZone));
    const from = data.total ? (data.page - 1) * 20 + 1 : 0;
    const to = Math.min(data.total, data.page * 20);
    const origin = (o?: StoreOrigin) => (o ? t(`storageOrigin.${o}`) : '—');

    const status = (s: SymbolDataStatus) => {
        if (s.state === 'memory') return <span className="text-faint">{t(`memoryOnly_${plan}`, { cap })}</span>;
        if (s.paused) return <span className="pill" data-paused="">{t('pausedTag')}</span>;
        if (s.failure) return <span className="pill is-down" title={when(s.failure.at)}>{t('barFailure', { reason: t(`barReasons.${s.failure.reason}`), time: when(s.failure.at) })}</span>;
        if (s.state === 'empty') return <span className="pill is-down">{s.requested ? t('noHistory') : t('waitingFill')}</span>;
        if (s.state === 'stale') return <span className="pill is-down">{tb('stateStale')}</span>;
        return <span className="pill is-up">{tb('stateOk')}</span>;
    };

    const stats = data.counts.memory > 0 ? [...STATS, 'memory' as const] : STATS;
    return (
        <div className="mt-2 grid gap-2.5" data-testid="stored-symbols" aria-busy={pending}>
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-7" role="group" aria-label={tb('filterLabel')}>
                {stats.map((f) => (
                    <button
                        key={f}
                        type="button"
                        data-stat={f}
                        aria-pressed={data.filter === f}
                        onClick={() => load({ filter: data.filter === f ? 'all' : f })}
                        className={`rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-hover ${data.filter === f ? 'bg-brand-soft' : 'bg-white/[0.03]'}`}
                    >
                        <span className={`block text-[15px] font-bold tabular-nums ${(f === 'problems' && data.counts.problems > 0) ? 'text-down' : ''}`}>{data.counts[f].toLocaleString(locale)}</span>
                        <span className="block text-[11.5px] text-faint">{tb(`filters.${f}`)}</span>
                    </button>
                ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
                <label className="relative flex-1 basis-40">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
                    <input
                        type="search"
                        value={q}
                        onChange={(e) => { typed.current = true; setQ(e.target.value); }}
                        placeholder={tb('search')}
                        aria-label={tb('search')}
                        data-testid="bars-search"
                        className="h-8 w-full rounded-lg bg-white/[0.04] pl-8 pr-2 text-[13px] outline-none ring-1 ring-line focus:ring-brand"
                    />
                </label>
                <div className="flex flex-wrap gap-1" role="group" aria-label={tb('filterLabel')}>
                    {PILLS.map((f) => (
                        <button key={f} type="button" data-filter={f} aria-pressed={data.filter === f} onClick={() => load({ filter: f })}
                            className={`btn btn-ghost h-7 px-2.5 text-[12px] ${data.filter === f ? 'is-on' : ''}`}>
                            {tb(`filters.${f}`)}
                        </button>
                    ))}
                </div>
                {pending && <Loader2 className="size-4 animate-spin text-faint" aria-hidden />}
            </div>

            <div className="overflow-x-auto rounded-[12px]">
                <table className="profile-bars data-table text-[12.5px] [&_td]:h-9 [&_th]:h-8">
                    <thead>
                        <tr>
                            <th>{tb('cols.symbol')}</th>
                            <th>{tb('cols.state')}</th>
                            <th>{tb('cols.origin')}</th>
                            <th>{tb('cols.since')}</th>
                            <th>{tb('cols.last')}</th>
                            <th className="is-num">{tb('cols.close')}</th>
                            <th className="is-num">{tb('cols.bars')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {data.rows.map((s) => (
                            <tr key={s.symbol} data-symbol={s.symbol} {...(s.state === 'memory' ? { 'data-memory': '' } : {})}>
                                <td className="font-semibold">{s.symbol}</td>
                                <td>{status(s)}</td>
                                <td className="text-faint">{s.state === 'memory' ? t('storageOrigin.watchlist') : origin(s.origin)}</td>
                                <td className="text-faint">{s.state !== 'memory' && s.storedSince ? s.storedSince : '—'}</td>
                                <td>{s.state === 'ok' || s.state === 'stale' ? s.lastDate : '—'}</td>
                                <td className="is-num">{s.state === 'ok' || s.state === 'stale' ? s.lastClose.toFixed(2) : '—'}</td>
                                <td className="is-num">{s.state === 'ok' || s.state === 'stale' ? s.bars.toLocaleString(locale) : '—'}</td>
                            </tr>
                        ))}
                        {data.rows.length === 0 && <tr><td colSpan={7} className="text-faint">{tb('none')}</td></tr>}
                    </tbody>
                </table>
            </div>

            <div className="flex items-center justify-between gap-2 text-[12px] text-faint tabular-nums">
                <span data-testid="bars-range">{failed ? <span className="text-down">{tb('failed')}</span> : data.total ? tb('range', { from, to, total: data.total }) : ''}</span>
                <span className="flex gap-1">
                    <button type="button" className="btn btn-ghost h-7 px-2 text-[12px]" disabled={pending || data.page <= 1} onClick={() => load({ page: data.page - 1 })} data-testid="bars-prev">
                        <ChevronLeft />{tb('prev')}
                    </button>
                    <button type="button" className="btn btn-ghost h-7 px-2 text-[12px]" disabled={pending || data.page >= data.pages} onClick={() => load({ page: data.page + 1 })} data-testid="bars-next">
                        {tb('next')}<ChevronRight />
                    </button>
                </span>
            </div>
        </div>
    );
}
