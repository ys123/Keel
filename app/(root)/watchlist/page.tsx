import { Suspense } from 'react';
import { Plus } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { getUserWatchlist } from '@/lib/actions/watchlist.actions';
import { getUserAlerts } from '@/lib/actions/alert.actions';
import { alertsEnabled } from '@/lib/market-data';
import { getWatchlistData } from '@/lib/actions/finnhub.actions';
import { getWatchlistLists } from '@/lib/actions/watchlist-lists.actions';
import { getDividendSnapshots } from '@/lib/actions/dividends.actions';
import WatchlistTable from '@/components/watchlist/WatchlistTable';
import AlertsPanel from '@/components/watchlist/AlertsPanel';
import NamedListTabs from '@/components/watchlist/NamedListTabs';
import NamedListTable from '@/components/watchlist/NamedListTable';
import AddToListButton from '@/components/watchlist/AddToListButton';
import Panel from '@/components/Panel';
import { FreshnessProvider, ReportedDataFreshness } from '@/components/DataFreshness';
import { SearchButton } from '@/components/SearchCommand';
import FocusNotice from '@/components/FocusNotice';
import { getFocusMode } from '@/lib/actions/behavior.actions';
import { getStoreState } from '@/lib/market/daily-bars';

const RowsSkeleton = ({ rows = 4 }: { rows?: number }) => (
    <div className="row-list" aria-busy="true">
        {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="flex items-center gap-3 px-3.5 py-3.5">
                <span className="size-8 animate-pulse rounded-full bg-hover" />
                <span className="h-3.5 flex-1 animate-pulse rounded-md bg-hover" />
                <span className="h-3.5 w-20 animate-pulse rounded-md bg-hover" />
            </div>
        ))}
    </div>
);

async function Symbols({ symbols, lists, notes }: { symbols: string[]; lists: { id: string; name: string }[]; notes: Record<string, string> }) {
    const [rows, dividends, storage, tb] = await Promise.all([
        getWatchlistData(symbols), getDividendSnapshots(symbols), getStoreState().catch(() => null), getTranslations('BrokerConnectionCard'),
    ]);
    // R54: watchlist symbols past the plan's cap are shown but not stored; say so on their row
    const memoryOnly: Record<string, string> = {};
    if (storage) for (const s of storage.overflow) if (symbols.includes(s)) memoryOnly[s] = tb(`memoryOnly_${storage.plan}`, { cap: storage.cap });
    return <WatchlistTable initialRows={rows} lists={lists} dividends={dividends} notes={notes} memoryOnly={memoryOnly} />;
}

// DB reads render first; everything from Finnhub streams in behind skeletons.
export default async function WatchlistPage({ searchParams }: { searchParams: Promise<{ list?: string }> }) {
    if (await getFocusMode()) {
        const tw = await getTranslations('WatchlistPage');
        return (
            <>
                <header className="page-head"><div><h1 className="page-title">{tw('title')}</h1></div></header>
                <FocusNotice />
            </>
        );
    }
    const [params, items, alerts, lists, t] = await Promise.all([
        searchParams,
        getUserWatchlist(),
        getUserAlerts(),
        getWatchlistLists(),
        getTranslations('WatchlistPage'),
    ]);
    const symbols: string[] = items.map((item: { symbol: string }) => item.symbol);
    const notes: Record<string, string> = Object.fromEntries(items.filter((i: { note?: string }) => i.note).map((i: { symbol: string; note: string }) => [i.symbol, i.note]));
    const activeAlerts = alerts.filter((a: { triggered?: boolean }) => !a.triggered).length;
    // The selection lives in the URL, so a list is linkable and the table below can be a server component.
    const active = lists.find((list) => list.id === params.list) ?? null;
    const listOptions = lists.map(({ id, name }) => ({ id, name }));

    return (
        <FreshnessProvider>
            <header className="page-head">
                <div>
                    <h1 className="page-title">{t('title')}</h1>
                    <p className="page-sub num flex flex-wrap items-center gap-x-2">
                        {t('symbolCount', { count: symbols.length })} <span aria-hidden>·</span> <ReportedDataFreshness />
                    </p>
                </div>
                <SearchButton className="btn btn-primary"><Plus /> {t('addSymbol')}</SearchButton>
            </header>

            {/* R52: the list switch is the header of the symbol table (one block), then alerts */}
            <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(300px,360px)]">
                <div className="flex min-w-0 flex-col gap-3">
                    <Panel
                        title={t('symbolsTitle')}
                        sub={t('symbolsSub')}
                        action={active ? <AddToListButton listId={active.id} listName={active.name} /> : undefined}
                    >
                        <NamedListTabs lists={lists} activeId={active?.id ?? null} starredCount={symbols.length} />
                        {active ? (
                            <Suspense fallback={<RowsSkeleton rows={Math.max(1, Math.min(active.count, 6))} />}>
                                <NamedListTable listId={active.id} listName={active.name} symbols={active.symbols} />
                            </Suspense>
                        ) : (
                            <Suspense fallback={<RowsSkeleton rows={Math.max(1, Math.min(symbols.length, 6))} />}>
                                <Symbols symbols={symbols} lists={listOptions} notes={notes} />
                            </Suspense>
                        )}
                    </Panel>
                </div>

                <Panel title={t('alertsTitle')} sub={alertsEnabled ? t('alertsSubActive', { count: activeAlerts }) : t('alertsSubPaused')} className="self-start">
                    <AlertsPanel alerts={alerts} />
                </Panel>
            </div>
        </FreshnessProvider>
    );
}
