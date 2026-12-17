'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { getCompanyRelations } from '@/lib/background/client';
import type { CompanyRelations, InstitutionalHolder } from '@/lib/company/relations';
import { cn } from '@/lib/utils';

// R77: the stock page watch view's "Owners & peers" tab. Read over /api/background when the tab is opened (never on
// page load: the 13F list costs an Alpha Vantage request), kept for the page's life. A part that can't be had is left
// out without a message (B291, B292); only when both are missing does one line say so.
const seen = new Map<string, CompanyRelations>();

export default function OwnershipTab({ symbol }: { symbol: string }) {
    const t = useTranslations('Ownership');
    const locale = useLocale();
    const [data, setData] = useState<CompanyRelations | null>(() => seen.get(symbol) ?? null);

    useEffect(() => {
        if (seen.has(symbol)) return;
        let live = true;
        getCompanyRelations(symbol).then(
            (r) => { seen.set(symbol, r); if (live) setData(r); },
            () => { if (live) setData({ institutions: null, peers: null }); },
        );
        return () => { live = false; };
    }, [symbol]);

    if (!data) return <div className="h-40 animate-pulse rounded-lg bg-hover/60" aria-busy="true" data-ownership="loading" />;
    const { institutions, peers } = data;
    if (!institutions && !peers?.length) return <p className="px-1 py-6 text-[13px] text-muted-foreground" data-ownership="empty">{t('empty')}</p>;

    const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
    const whole = new Intl.NumberFormat(locale);
    const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${compact.format(Math.abs(n))}`;

    return (
        <div className="flex flex-col gap-4" data-ownership="ready">
            {institutions && (
                <section data-ownership-institutions>
                    <div className="flex flex-wrap items-baseline justify-between gap-2 pb-1 text-[11px] font-bold uppercase tracking-[0.06em] text-faint">
                        <span>{t('topHolders', { count: institutions.holders.length })}</span>
                        <span className="num normal-case tracking-normal">
                            {[
                                institutions.ownershipPct !== null ? t('ownership', { pct: institutions.ownershipPct }) : null,
                                institutions.totalHolders !== null ? t('holders', { count: whole.format(institutions.totalHolders) }) : null,
                                institutions.holdersIncreased !== null && institutions.holdersDecreased !== null
                                    ? t('moves', { up: whole.format(institutions.holdersIncreased), down: whole.format(institutions.holdersDecreased) }) : null,
                            ].filter(Boolean).join(' · ')}
                        </span>
                    </div>
                    <div className="overflow-x-auto">
                        <table className="w-full table-fixed text-[13px]">
                            <thead className="text-[11.5px] text-faint">
                                <tr>
                                    <th className="w-[48%] sm:w-[46%] py-1 pe-2 text-start font-medium">{t('colHolder')}</th>
                                    <th className="w-[22%] sm:w-[14%] px-2 py-1 text-end font-medium">{t('colShares')}</th>
                                    <th className="w-[30%] sm:w-[24%] px-2 py-1 text-end font-medium">{t('colChange')}</th>
                                    <th className="hidden w-[16%] py-1 ps-2 sm:table-cell text-end font-medium">{t('colReported')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {institutions.holders.map((h, i) => <HolderRow key={`${h.name}-${i}`} h={h} fmt={compact.format} signed={signed} t={t} />)}
                            </tbody>
                        </table>
                    </div>
                    <p className="pt-1 text-[12px] text-faint">{t('source')}</p>
                </section>
            )}
            {peers && peers.length > 0 && (
                <section data-ownership-peers>
                    <div className="pb-1.5 text-[11px] font-bold uppercase tracking-[0.06em] text-faint">{t('peers')}</div>
                    <ul className="flex flex-wrap gap-1.5">
                        {peers.map((p) => (
                            <li key={p}>
                                <Link href={`/stocks/${encodeURIComponent(p)}?view=watch`} className="pill mono hover:text-brand-ink" data-peer={p}>{p}</Link>
                            </li>
                        ))}
                    </ul>
                    <p className="pt-1.5 text-[12px] text-faint">{t('peersSource')}</p>
                </section>
            )}
        </div>
    );
}

function HolderRow({ h, fmt, signed, t }: { h: InstitutionalHolder; fmt: (n: number) => string; signed: (n: number) => string; t: ReturnType<typeof useTranslations<'Ownership'>> }) {
    const change = h.changeType === 'new' ? t('new') : h.change === null ? '—' : (
        <>
            {signed(h.change)}
            {h.changePct !== null && h.change !== 0 && <span className="hidden sm:inline"> ({h.changePct > 0 ? '+' : ''}{h.changePct.toFixed(Math.abs(h.changePct) < 0.1 ? 2 : 1)}%)</span>}
        </>
    );
    return (
        <tr className="border-t border-line">
            <td className="truncate py-1.5 pe-2 text-foreground" title={h.name}>{h.name}</td>
            <td className="num px-2 py-1.5 text-end">{fmt(h.shares)}</td>
            <td className={cn('num whitespace-nowrap px-2 py-1.5 text-end', h.changeType === 'new' || (h.change ?? 0) > 0 ? 'text-up' : (h.change ?? 0) < 0 ? 'text-down' : 'text-muted-foreground')}>{change}</td>
            <td className="num hidden py-1.5 ps-2 text-end text-muted-foreground sm:table-cell">{h.reported ?? '—'}</td>
        </tr>
    );
}
