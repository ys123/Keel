import { getDividendSnapshots } from '@/lib/actions/dividends.actions';
import { getStoredWatchlistRows } from '@/lib/watchlist-rows';
import WatchlistTable from './WatchlistTable';

// The stocks inside one named list (R65): database only on the server (stored names, stored closes, stored dividends),
// the same table as the starred list, which fills in quotes in the browser.
export default async function NamedListTable({
    listId,
    listName,
    symbols,
}: {
    listId: string;
    listName: string;
    symbols: { symbol: string; company: string }[];
}) {
    const started = Date.now();
    const tickers = symbols.map((s) => s.symbol);
    const [rows, dividends] = await Promise.all([getStoredWatchlistRows(symbols), getDividendSnapshots(tickers)]);
    console.log(`[watchlist] list=${listId} rows=${rows.length} ms=${Date.now() - started}`);
    return <WatchlistTable variant="list" listId={listId} listName={listName} initialRows={rows} dividends={dividends} />;
}
