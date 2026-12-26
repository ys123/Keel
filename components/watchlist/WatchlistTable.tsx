"use client";

import { nowInNewYork } from '@/lib/nyse-calendar';
import { sessionClose } from '@/lib/chart/intraday';
import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Bell, Search, Star } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { DividendYieldCell, NextExDateCell } from "./DividendCells";
import type { DividendSnapshot } from "@/lib/dividends";
import CreateAlertModal from "./CreateAlertModal";
import AddToListMenu from "./AddToListMenu";
import WhyNote from "./WhyNote";
import WatchlistButton from "@/components/WatchlistButton";
import ChangePill from "@/components/ChangePill";
import PriceFlash from "@/components/PriceFlash";
import { useLiveQuoteFeed } from "@/hooks/useLiveQuotes";
import { useReportFreshness } from "@/components/DataFreshness";
import { SearchButton } from "@/components/SearchCommand";
import { formatNumber, formatPrice } from "@/lib/utils";
import { alertsEnabled } from "@/lib/market-data";
import { hasFinnhubQuotes } from "@/lib/markets";
import RemoveFromListButton from "./RemoveFromListButton";
import type { WatchlistRow } from "@/lib/watchlist-rows";

type Row = WatchlistRow;
const SUGGESTIONS = ['AAPL', 'NVDA', 'MSFT', 'TSLA', 'AMZN'];

/** Quotes, names, logos and market caps laid over the database rows (R65). A name from the feed that is just the ticker never replaces a stored one. */
function newerQuote(row: Row, time?: number) {
    if (!time || !Number.isFinite(time)) return !row.closeDate && !row.quoteTime;
    if (time < (row.quoteTime ?? 0)) return false;
    if (!row.closeDate) return true;
    const ny = nowInNewYork(new Date(time * 1000));
    return ny.date > row.closeDate || (ny.date === row.closeDate && ny.minutes >= sessionClose(row.closeDate));
}

export function enrichRows(base: Row[], fetched: Partial<Row>[]): Row[] {
    const by = new Map(fetched.filter((r) => r.symbol).map((r) => [r.symbol!, r]));
    return base.map((r) => {
        const f = by.get(r.symbol);
        if (!f) return r;
        return {
            ...r,
            ...(f.price && newerQuote(r, f.quoteTime) ? { price: f.price, change: f.change ?? 0, changePercent: f.changePercent ?? 0, quoteTime: f.quoteTime ?? 0, closeDate: undefined } : {}),
            ...(f.name && f.name !== r.symbol ? { name: f.name } : {}),
            ...(f.logo ? { logo: f.logo } : {}),
            ...(f.marketCap ? { marketCap: f.marketCap } : {}),
            ...(f.currency ? { currency: f.currency } : {}),
        };
    });
}

// One table for the starred list and the named lists (R65): rows come from the database, so it shows at once; quotes
// arrive from /api/watchlist/rows and the Tiingo stream.
type ListProps = { variant: 'list'; listId: string; listName: string };
type StarredProps = { variant?: 'starred'; lists?: { id: string; name: string }[]; notes?: Record<string, string>; memoryOnly?: Record<string, string> };
export default function WatchlistTable(props: { initialRows: Row[]; dividends?: Record<string, DividendSnapshot> } & (ListProps | StarredProps)) {
    const { initialRows, dividends = {} } = props;
    const starred = props.variant !== 'list' ? props : null;
    const list = props.variant === 'list' ? props : null;
    const lists = starred?.lists ?? [];
    const notes = starred?.notes;
    const memoryOnly = starred?.memoryOnly ?? {};
    const t = useTranslations('WatchlistTableRow');
    const tn = useTranslations('NamedLists');
    const th = useTranslations('WatchlistTable.headers');
    const tw = useTranslations('WatchlistTable');
    const locale = useLocale();
    const [baseRows, setBaseRows] = useState(initialRows);
    const [fetched, setFetched] = useState<Partial<Row>[]>([]);
    const { quotes: live, streaming } = useLiveQuoteFeed(baseRows.map((r) => r.symbol));
    const symbolKey = initialRows.map((r) => r.symbol).join(',');

    // Server re-renders (after add/remove) replace the local copy
    useEffect(() => setBaseRows(initialRows), [initialRows]);

    // Quotes and profiles after the rows are on screen, never in the render path
    useEffect(() => {
        if (!symbolKey) return;
        let cancelled = false;
        fetch(`/api/watchlist/rows?symbols=${encodeURIComponent(symbolKey)}`)
            .then((res) => (res.ok ? res.json() : []))
            .then((next: Partial<Row>[]) => { if (!cancelled && Array.isArray(next)) setFetched(next); })
            .catch(() => { /* keep the stored closes */ });
        return () => { cancelled = true; };
    }, [symbolKey]);

    const rows = enrichRows(baseRows, fetched).map((r) => {
        const q = live[r.symbol];
        return q?.c && newerQuote(r, q.t) ? { ...r, price: q.c, change: q.d ?? r.change, changePercent: q.dp ?? r.changePercent, quoteTime: q.t ?? r.quoteTime, closeDate: undefined } : r;
    });
    // R64: the page header's label says where these prices come from and how old the newest one is
    const newest = rows.reduce((m, r) => Math.max(m, r.quoteTime ?? 0), 0);
    useReportFreshness(streaming, newest || undefined);

    if (rows.length === 0 && list) {
        return (
            <div className="empty-state py-12">
                <span className="empty-icon"><Star className="size-5" /></span>
                <h3>{tn('emptyTitle', { list: list.listName })}</h3>
                <p className="max-w-sm">{tn('emptyBody')}</p>
            </div>
        );
    }
    if (rows.length === 0) {
        return (
            <div className="empty-state">
                <span className="empty-icon"><Star className="size-5" /></span>
                <h3>{t('emptyTitle')}</h3>
                <p className="max-w-sm">{t('emptyBody')}</p>
                <SearchButton className="btn btn-primary mt-3"><Search /> {t('searchStocks')}</SearchButton>
                <div className="mt-4 flex flex-wrap justify-center gap-1.5">
                    {SUGGESTIONS.map((s) => (
                        <Link key={s} href={`/stocks/${s}`} className="pill mono h-7 px-3 hover:bg-hover hover:text-foreground">{s}</Link>
                    ))}
                </div>
            </div>
        );
    }

    return (
        // Columns drop by the card's width, not the viewport's, so the table fits wherever it sits.
        // In a phone-width card the layout is fixed: the name truncates and the % pill sits under the price.
        <div className="@container overflow-x-auto rounded-[14px]">
            <table className="data-table @max-[560px]:table-fixed @max-[560px]:[&_td]:px-2 @max-[560px]:[&_th]:px-2">
                <thead>
                    <tr>
                        <th className="@max-[560px]:truncate">{th('company')}</th>
                        <th className="is-num @max-[560px]:w-[112px]">{th('price')}</th>
                        <th className="is-num @max-[560px]:hidden">{t('today')}</th>
                        <th className="is-num @max-[740px]:hidden">{th('change')}</th>
                        <th className="is-num @max-[660px]:hidden">{th('marketCap')}</th>
                        <th className="is-num @max-[700px]:hidden">{th('dividendYield')}</th>
                        <th className="is-num @max-[820px]:hidden">{th('nextExDate')}</th>
                        <th className={list ? "w-[88px] @max-[560px]:w-12" : "w-[88px] @max-[560px]:w-[76px]"}><span className="sr-only">{th('action')}</span></th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <tr key={row.symbol}>
                            <td className="max-w-[320px]">
                                <Link href={`/stocks/${row.symbol}`} className="group flex items-center gap-3">
                                    {row.logo ? (
                                        <span className="logo-well @max-[560px]:hidden">
                                            {/* eslint-disable-next-line @next/next/no-img-element -- company logos come from any host; next.config allows no remote images on purpose */}
                                            <img src={row.logo} alt="" className="size-full object-contain p-1" />
                                        </span>
                                    ) : (
                                        <span className="logo-well is-empty @max-[560px]:hidden">{row.symbol[0]}</span>
                                    )}
                                    <span className="flex min-w-0 flex-col">
                                        <span dir="auto" className="block max-w-40 truncate font-semibold @max-[560px]:order-2 @max-[560px]:text-xs @max-[560px]:font-normal @max-[560px]:text-faint @min-[900px]:max-w-56 text-foreground group-hover:text-brand-ink transition-colors" title={row.name}>{row.name}</span>
                                        <span className="mono block truncate text-[12px] text-faint @max-[560px]:order-1 @max-[560px]:text-sm @max-[560px]:font-semibold @max-[560px]:text-foreground">{row.symbol}</span>
                                    </span>
                                </Link>
                                {/* R21: only on the starred list, where the note is stored */}
                                {notes && <WhyNote symbol={row.symbol} initial={notes[row.symbol]} />}
                                {memoryOnly[row.symbol] && <p className="mt-0.5 text-[11.5px] text-faint" data-memory-only="">{memoryOnly[row.symbol]}</p>}
                            </td>
                            <td className="is-num font-semibold text-foreground" data-price-cell="">
                                <PriceFlash value={row.price} className="px-1">{row.price ? formatPrice(row.price, row.currency) : '—'}</PriceFlash>
                                {row.closeDate && <span className="block text-[11px] font-normal text-faint" title={tw('storedCloseHint')}>{tw('storedClose', { date: row.closeDate.slice(5) })}</span>}
                                <div className="mt-1 @min-[560px]:hidden"><ChangePill value={row.price && !row.closeDate ? row.changePercent : null} /></div>
                            </td>
                            <td className="is-num @max-[560px]:hidden"><ChangePill value={row.price && !row.closeDate ? row.changePercent : null} /></td>
                            <td className="is-num text-muted-foreground @max-[740px]:hidden">{row.price && !row.closeDate ? `${row.change > 0 ? '+' : ''}${row.change.toFixed(2)}` : '—'}</td>
                            <td className="is-num text-muted-foreground @max-[660px]:hidden">{row.marketCap ? formatNumber(row.marketCap) : '—'}</td>
                            <DividendYieldCell snapshot={dividends[row.symbol.toUpperCase()]} price={row.price} className="@max-[700px]:hidden" />
                            <NextExDateCell snapshot={dividends[row.symbol.toUpperCase()]} locale={locale} estimatedHint={tw('estimatedHint')} className="@max-[820px]:hidden" />
                            <td>
                                {list ? (
                                <div className="flex items-center justify-end gap-1">
                                    <RemoveFromListButton listId={list.listId} listName={list.listName} symbol={row.symbol} />
                                </div>
                                ) : (
                                <div className="flex items-center justify-end gap-1">
                                    <AddToListMenu symbol={row.symbol} company={row.name} lists={lists} />
                                    {alertsEnabled && hasFinnhubQuotes(row.symbol) && (
                                        <CreateAlertModal symbol={row.symbol} currentPrice={row.price} currency={row.currency}>
                                            <button type="button" className="icon-btn" title={t('setAlertLabel', { symbol: row.symbol })} aria-label={t('setAlertLabel', { symbol: row.symbol })}>
                                                <Bell />
                                            </button>
                                        </CreateAlertModal>
                                    )}
                                    <WatchlistButton
                                        symbol={row.symbol}
                                        company={row.name}
                                        isInWatchlist
                                        variant="icon"
                                        onWatchlistChange={(sym, added) => {
                                            if (!added) setBaseRows((current) => current.filter((r) => r.symbol !== sym));
                                        }}
                                    />
                                </div>
                                )}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
