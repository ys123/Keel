import { Suspense } from 'react';
import { Plus } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { getUserWatchlist } from '@/lib/actions/watchlist.actions';
import { getUserAlerts } from '@/lib/actions/alert.actions';
import { alertsEnabled } from '@/lib/market-data';
import { getStoredWatchlistRows } from '@/lib/watchlist-rows';
import { getWatchlistLists } from '@/lib/actions/watchlist-lists.actions';
import { getDividendSnapshots } from '@/lib/actions/dividends.actions';
import WatchlistTable from '@/components/watchlist/WatchlistTable';
import AlertsPanel from '@/components/watchlist/AlertsPanel';
import NamedListTabs from '@/components/watchlist/NamedListTabs';
import NamedListTable from '@/components/watchlist/NamedListTable';
import { ListSwitchBody, ListSwitchProvider } from '@/components/watchlist/ListSwitch';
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

async function Symbols({ items, lists, notes }: { items: { symbol: string; company: string }[]; lists: { id: string; name: string }[]; notes: Record<string, string> }) {
    const started = Date.now();
    const symbols = items.map((i) => i.symbol);
    // R65: database only; quotes, logos and market caps arrive in the browser
    const [rows, dividends, storage, tb] = await Promise.all([
        getStoredWatchlistRows(items), getDividendSnapshots(symbols), getStoreState().catch(() => null), getTranslations('BrokerConnectionCard'),
    ]);
    console.log(`[watchlist] list=starred rows=${rows.length} ms=${Date.now() - started}`);
    // R54: watchlist symbols past the plan's cap are shown but not stored; say so on their row
    const memoryOnly: Record<string, string> = {};
    if (storage) for (const s of storage.overflow) if (symbols.includes(s)) memoryOnly[s] = tb(`memoryOnly_${storage.plan}`, { cap: storage.cap });
    return <WatchlistTable initialRows={rows} lists={lists} dividends={dividends} notes={notes} memoryOnly={memoryOnly} />;
}

// Alerts (paused) read on their own, so they never hold up the table
async function Alerts() {
    const [alerts, t] = await Promise.all([getUserAlerts(), getTranslations('WatchlistPage')]);
    const activeAlerts = alerts.filter((a: { triggered?: boolean }) => !a.triggered).length;
    return (
        <Panel id="alerts" title={t('alertsTitle')} sub={alertsEnabled ? t('alertsSubActive', { count: activeAlerts }) : t('alertsSubPaused')} className="self-start">
            <AlertsPanel alerts={alerts} />
        </Panel>
    );
}

// Database reads only on the server (R65); quotes from Finnhub and the Tiingo stream arrive in the browser.
// Test report BUG-19: every page is titled "X | Keel"
export async function generateMetadata() {
    const t = await getTranslations('Sidebar');
    return { title: `${t('watchlist')} | Keel` };
}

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
    const [params, items, lists, t] = await Promise.all([
        searchParams,
        getUserWatchlist(),
        getWatchlistLists(),
        getTranslations('WatchlistPage'),
    ]);
    const symbols: string[] = items.map((item: { symbol: string }) => item.symbol);
    const notes: Record<string, string> = Object.fromEntries(items.filter((i: { note?: string }) => i.note).map((i: { symbol: string; note: string }) => [i.symbol, i.note]));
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

            {!alertsEnabled && <a className="text-[13px] text-faint underline xl:hidden" href="#alerts">{t('alertsSubPaused')}</a>}
            {/* R52: the list switch is the header of the symbol table (one block), then alerts */}
            <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(300px,360px)]">
                <div className="flex min-w-0 flex-col gap-3">
                    <Panel
                        title={t('symbolsTitle')}
                        info={t('symbolsSub')}
                        action={active ? <AddToListButton listId={active.id} listName={active.name} /> : undefined}
                    >
                        <ListSwitchProvider activeId={active?.id ?? null}>
                            <NamedListTabs lists={lists} activeId={active?.id ?? null} starredCount={symbols.length} />
                            <ListSwitchBody>
                                {active ? (
                                    <Suspense key={active.id} fallback={<RowsSkeleton rows={Math.max(1, Math.min(active.count, 6))} />}>
                                        <NamedListTable listId={active.id} listName={active.name} symbols={active.symbols} />
                                    </Suspense>
                                ) : (
                                    <Suspense key="starred" fallback={<RowsSkeleton rows={Math.max(1, Math.min(symbols.length, 6))} />}>
                                        <Symbols items={items.map((i: { symbol: string; company?: string }) => ({ symbol: i.symbol, company: i.company ?? i.symbol }))} lists={listOptions} notes={notes} />
                                    </Suspense>
                                )}
                            </ListSwitchBody>
                        </ListSwitchProvider>
                    </Panel>
                </div>

                <Suspense fallback={<Panel id="alerts" title={t('alertsTitle')} className="self-start"><RowsSkeleton rows={2} /></Panel>}>
                    <Alerts />
                </Suspense>
            </div>
        </FreshnessProvider>
    );
}
