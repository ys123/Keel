"use client"

import { useEffect, useState } from "react"
import { CommandDialog, CommandEmpty, CommandInput, CommandList } from "@/components/ui/command"
import { ArrowUpRight, Loader2, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { addSymbolToList } from "@/lib/actions/watchlist-lists.actions";
import { useDebounce } from "@/hooks/useDebounce";
import { cn } from "@/lib/utils";
// 2026-12-16 the user asked for the palette's original search back: a server action, as upstream had it (it had
// moved to /api/background in #113 and broke with that route's origin check, test report BUG-03).
import { searchStocksForPalette } from '@/lib/actions/finnhub.actions';

const OPEN_SEARCH_EVENT = 'open-search';

// One palette is mounted in the app shell, so a request to file results into a named list has to
// travel with the open event rather than through props.
type ListTarget = { id: string; name: string };
let requestedList: ListTarget | null = null;
let requestedWatch = false;

// Any button can open the one palette mounted in the app shell.
export const openSearch = () => window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));

// Opens the same palette in "add to this list" mode: each result gets an Add button and nothing is
// added to the starred watchlist.
export const openSearchForList = (id: string, name: string) => {
    requestedList = { id, name };
    window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
};

// R30: the palette opened from /market: results open the stock page's watch view (?view=watch).
export const openSearchForWatch = () => {
    requestedWatch = true;
    window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
};

export const SearchButton = ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <button type="button" onClick={openSearch} className={className}>{children}</button>
);

type Pinned = { symbol: string; company: string };

// Symbols the user already has (the watchlist in the sidebar) that match the query: found even when Finnhub can't
// be asked, and listed first.
export function localMatches(query: string, pinned: Pinned[]): StockWithWatchlistStatus[] {
    const q = query.trim().toUpperCase();
    if (!q) return [];
    return pinned
        .filter(({ symbol, company }) => symbol.toUpperCase().startsWith(q) || company.toUpperCase().includes(q))
        .map(({ symbol, company }) => ({ symbol, name: company, exchange: '', type: '', isInWatchlist: true }));
}

export function mergeResults(local: StockWithWatchlistStatus[], remote: StockWithWatchlistStatus[]): StockWithWatchlistStatus[] {
    const seen = new Set(local.map((s) => s.symbol));
    return [...local, ...remote.filter((s) => !seen.has(s.symbol))];
}

export default function SearchCommand({ initialStocks, watchlist = [] }: { initialStocks: StockWithWatchlistStatus[]; watchlist?: Pinned[] }) {
    const router = useRouter();
    const t = useTranslations('SearchCommand');
    const [open, setOpen] = useState(false)
    const [searchTerm, setSearchTerm] = useState("")
    const [loading, setLoading] = useState(false)
    const [stocks, setStocks] = useState<StockWithWatchlistStatus[]>(initialStocks);
    // The last search failed (Finnhub unreachable, no key, signed out): say so instead of "nothing matches"
    const [failed, setFailed] = useState<null | 'no_key' | 'signed_out' | 'failed'>(null);
    const [retry, setRetry] = useState(0);
    // Set only when a named list asked for the palette, so the default behaviour is untouched.
    const [listTarget, setListTarget] = useState<ListTarget | null>(null);
    const [watchMode, setWatchMode] = useState(false);
    const [adding, setAdding] = useState<string | null>(null);
    // The palette starts closed, so render it only after hydration (avoids Radix id mismatches)
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);

    const isSearchMode = !!searchTerm.trim();
    const displayStocks = isSearchMode ? stocks : stocks?.slice(0, 10);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
                e.preventDefault()
                // The shortcut is always a plain search; it bypasses onOpenChange, so clear the target here.
                setListTarget(null)
                setWatchMode(false)
                setOpen(v => !v)
            }
        }
        const onOpen = () => {
            // Read once, then clear: a later plain open must not keep adding to the old list.
            setListTarget(requestedList);
            setWatchMode(requestedWatch && !requestedList);
            requestedList = null;
            requestedWatch = false;
            setOpen(true);
        }
        window.addEventListener("keydown", onKeyDown)
        window.addEventListener(OPEN_SEARCH_EVENT, onOpen)
        return () => {
            window.removeEventListener("keydown", onKeyDown)
            window.removeEventListener(OPEN_SEARCH_EVENT, onOpen)
        }
    }, [])

    const handleSearch = async () => {
        if(!isSearchMode) return setStocks(initialStocks);

        const query = searchTerm.trim();
        const local = localMatches(query, watchlist);
        setLoading(true)
        setFailed(null)
        try {
            const res = await searchStocksForPalette(query);
            if (res.ok) setStocks(mergeResults(local, res.stocks));
            else { setStocks(local); setFailed(res.reason); }
        } catch {
            setStocks(local)
            setFailed('failed')
        } finally {
            setLoading(false)
        }
    }

    const debouncedSearch = useDebounce(handleSearch, 300);

    useEffect(() => {
        debouncedSearch();
    }, [debouncedSearch, searchTerm, retry]);

    const handleSelectStock = () => {
        setOpen(false);
        setSearchTerm("");
        setStocks(initialStocks);
        setFailed(null);
    }

    const failedLine = isSearchMode && failed ? (
        <div className="search-list-indicator flex flex-wrap items-center justify-center gap-2 text-down" role="alert" data-search-failed>
            <span>{t(failed === 'no_key' ? 'failedNoKey' : failed === 'signed_out' ? 'failedSignedOut' : 'failed')}</span>
            {failed === 'failed' && <button type="button" className="btn btn-ghost h-7" onClick={() => setRetry((n) => n + 1)}>{t('retry')}</button>}
        </div>
    ) : null;

    const addToList = async (stock: StockWithWatchlistStatus) => {
        if (!listTarget || adding) return;
        setAdding(stock.symbol);
        try {
            const result = await addSymbolToList(listTarget.id, stock.symbol, stock.name);
            if ('error' in result) {
                toast.error(result.error);
                return;
            }
            toast.success(t('addedToList', { symbol: stock.symbol, list: listTarget.name }));
            // The palette stays open so several stocks can be filed in one go.
            router.refresh();
        } catch {
            toast.error(t('addFailed'));
        } finally {
            setAdding(null);
        }
    };

    if (!mounted) return null;

    return (
        <CommandDialog
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (!next) { setListTarget(null); setWatchMode(false); }
            }}
            title={t('dialogTitle')}
            description={t('dialogDescription')}
            className="search-dialog"
        >
            <div className="search-field">
                <CommandInput
                    value={searchTerm}
                    onValueChange={setSearchTerm}
                    placeholder={listTarget ? t('listPlaceholder', { list: listTarget.name }) : t('placeholder')}
                    className="search-input"
                />
                {loading && <Loader2 className="search-loader" />}
            </div>
            <CommandList className="search-list">
                {loading ? (
                    <CommandEmpty className="search-list-empty">{t('searching')}</CommandEmpty>
                ) : displayStocks?.length === 0 ? (
                    failedLine ?? <div className="search-list-indicator">
                        {isSearchMode ? t('noMatch', { query: searchTerm.trim() }) : t('noStocks')}
                    </div>
                ) : (
                    <ul>
                        {failedLine && <li>{failedLine}</li>}
                        <li className="search-count">
                            {listTarget
                                ? t.rich('addingTo', { list: listTarget.name, name: (chunks) => <span className="font-semibold">{chunks}</span> })
                                : isSearchMode ? t('results') : t('popular')}
                            <span className="num"> · {displayStocks?.length || 0}</span>
                        </li>
                        {displayStocks?.map((stock) => (
                            <li key={stock.symbol} className={cn('search-item', listTarget && 'flex items-center gap-1 pe-2')}>
                                <Link
                                    href={watchMode ? `/stocks/${stock.symbol}?view=watch` : `/stocks/${stock.symbol}`}
                                    onClick={(e) => {
                                        // In list mode the row files the stock instead of navigating:
                                        // the prompt says "add", and the row is the biggest target.
                                        // A modified click is still a request to open the stock.
                                        if (listTarget) {
                                            if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                                            e.preventDefault();
                                            addToList(stock);
                                            return;
                                        }
                                        handleSelectStock();
                                    }}
                                    className={cn('search-item-link group', listTarget && 'min-w-0 flex-1')}
                                >
                                    <span className="mono w-20 shrink-0 text-[13px] font-semibold text-brand-ink truncate">{stock.symbol}</span>
                                    <span className="search-item-name flex-1">{stock.name}</span>
                                    <span className="hidden sm:block text-xs text-faint truncate max-w-40">{[stock.exchange, stock.type].filter(Boolean).join(' · ')}</span>
                                    <ArrowUpRight className="size-4 text-faint opacity-0 group-hover:opacity-100 transition-opacity" />
                                </Link>
                                {listTarget && (
                                    <button
                                        type="button"
                                        onClick={() => addToList(stock)}
                                        disabled={adding !== null}
                                        className="pill h-7 shrink-0"
                                        title={t('addTitle', { symbol: stock.symbol, list: listTarget.name })}
                                    >
                                        <Plus className="size-3.5" /> {adding === stock.symbol ? t('adding') : t('add')}
                                    </button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </CommandList>
        </CommandDialog>
    )
}
