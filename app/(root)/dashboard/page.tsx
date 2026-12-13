import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import Calculator from '@/components/calculator/Calculator';
import Panel from '@/components/Panel';
import { getLedgers, type LedgerView } from '@/lib/actions/ledger.actions';
import { basketInForce } from '@/lib/market/is-fund';
import { formatCents } from '@/lib/ledger/money';
import { getLedgerPrices } from '@/lib/ledger/prices';
import { sumTotals, valueLedger } from '@/lib/ledger/value';
import { getIbkrStatus } from '@/lib/actions/ibkr.actions';
import { getStoredLatest } from '@/lib/market/daily-bars';
import { assessFreshness } from '@/lib/market/freshness';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { getFundingState } from '@/lib/actions/funding.actions';
import { getOrderSettings } from '@/lib/actions/order-settings.actions';
import { getBoundaryChoices } from '@/lib/actions/boundary.actions';
import { orderCycle } from '@/lib/boundary';
import StockReviewCard from '@/components/StockReviewCard';
import { getStockReviews } from '@/lib/actions/stock-plan.actions';
import { getPendingEvents } from '@/lib/actions/events.actions';
import { overviewStatus } from '@/lib/overview/status';
import StatusBar from '@/components/StatusBar';

export async function generateMetadata() {
    const t = await getTranslations('Dashboard');
    return { title: `${t('title')} | OpenStock` };
}

// Overview (T4): what to do this week, and nothing else. A status bar when something needs handling (R52), this week's
// order card (the /plan calculator, first section only, with the month calendar), the next buy date and the account's
// total return at the last close (distributions included). No market tiles, heatmaps or news.
export default async function Dashboard() {
    const [t, locale] = await Promise.all([getTranslations('Dashboard'), getLocale()]);
    const today = nowInNewYork().date;
    const [funding, orderSettings, choices, reviews, pendingEvents] = await Promise.all([getFundingState(), getOrderSettings(), getBoundaryChoices(), getStockReviews(), getPendingEvents()]);
    // A merged boundary week (R17) moves the next buy to d1
    const cycle = orderCycle(today, new Set(orderSettings?.closed ?? []), funding.schedule, choices);

    // Every Portfolio in use (R10, R60), each valued on its own and then added up; archived ones are left out
    const [ledgers, ibkrStatus] = await Promise.all([
        getLedgers().catch(() => [] as LedgerView[]),
        getIbkrStatus().catch(() => null),
    ]);
    const views = ledgers.filter((v) => v.entries.length > 0);
    const symbols = [...new Set(views.flatMap((v) => Object.keys(v.holdings.positions)))].sort();
    const etfView = ledgers.find((v) => v.portfolio.role === 'etf');
    const schwabHeld = etfView ? Object.keys(etfView.holdings.positions).filter((s) => etfView.holdings.positions[s] !== 0) : [];
    const basket = await basketInForce();
    const [prices, latest] = await Promise.all([
        symbols.length ? getLedgerPrices(symbols) : views.length ? { prices: {} as Record<string, number | null> } : null,
        getStoredLatest([...new Set([...schwabHeld, ...basket])]),
    ]);
    const perAccount = prices ? views.map((v) => ({ name: v.portfolio.name, totals: valueLedger(v.entries, prices.prices).totals })) : [];
    const totals = perAccount.length ? sumTotals(perAccount.map((a) => a.totals)) : null;
    const fresh = Object.entries(latest).map(([symbol, row]) => ({ symbol, ...assessFreshness(row?.date ?? null) }));
    const staleList = fresh.filter((f) => f.stale);

    const fmt = (s: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }) => {
        const [y, m, d] = s.split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale, { ...opts, timeZone: 'UTC' });
    };
    const signed = (n: number) => `${n > 0 ? '+' : ''}${formatCents(n)}`;
    const tone = (n: number | null) => (!n ? '' : n > 0 ? 'text-up' : 'text-down');
    const tile = 'flex flex-col gap-1 p-4 text-[13px]';

    // R52 ① the status bar: merges the old broker reminder and the data-freshness panel (the per-symbol list is in
    // Profile → data sources)
    const status = overviewStatus({
        ibkr: ibkrStatus ? { connected: ibkrStatus.connected, token: ibkrStatus.connected ? ibkrStatus.token : undefined } : null,
        staleSymbols: staleList.map((f) => f.symbol),
        pendingEvents: pendingEvents.length,
    });

    // R52 order: status bar → this week's order (with the month calendar) → next buy date, beside it → total return →
    // stock review cards (only when there are any)
    return (
        <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-3">
            <StatusBar lines={status} />
            <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(280px,340px)]">
                <div className="flex min-w-0 flex-col gap-3">
                    <Calculator compact />
                </div>

                <div className="flex min-w-0 flex-col gap-3">
                    <Panel title={t('nextBuyTitle')}>
                        <div className={tile}>
                            {cycle ? (
                                <>
                                    <span className="num text-[20px] font-bold">{fmt(cycle.next)}</span>
                                    <span className="text-faint">
                                        {cycle.next === today ? t('nextBuyToday') : t('nextBuyIn', { index: cycle.dates.indexOf(cycle.next) + 1, count: cycle.dates.length, month: fmt(cycle.next, { month: 'long' }) })}
                                    </span>
                                </>
                            ) : <span className="text-faint">—</span>}
                        </div>
                    </Panel>

                    <Panel title={t('totalReturnTitle')} info={t('totalReturnSub')}>
                        <div className={tile}>
                            {totals && totals.totalReturnCents !== null ? (
                                <>
                                    <span className={`num text-[24px] font-bold ${tone(totals.totalReturnCents)}`}>{signed(totals.totalReturnCents)}</span>
                                    {totals.totalReturnPct !== null && (
                                        <span className={`num ${tone(totals.totalReturnCents)}`}>{`${totals.totalReturnPct > 0 ? '+' : ''}${(totals.totalReturnPct * 100).toFixed(2)}%`}</span>
                                    )}
                                    <span className="text-faint">
                                        {t('totalReturnSplit', {
                                            price: totals.unrealizedCents === null ? '—' : signed(totals.unrealizedCents + totals.realizedCents),
                                            dist: signed(totals.distributionsNetCents),
                                        })}
                                    </span>
                                    {perAccount.length > 1 && (
                                        <span className="text-faint">
                                            {perAccount.map((a) => `${a.name} ${a.totals.totalReturnCents === null ? '—' : signed(a.totals.totalReturnCents)}`).join(' · ')}
                                        </span>
                                    )}
                                    <Link href="/ledger" className="text-faint underline">{t('openLedger')}</Link>
                                </>
                            ) : (
                                <span className="text-faint">{views.length ? t('totalReturnNoPrice') : t('totalReturnEmpty')}</span>
                            )}
                        </div>
                    </Panel>
                </div>
            </div>
            {/* R26: a stock 30% under its average cost gets one review card (never a sell prompt) */}
            {reviews.map((r) => <StockReviewCard key={r.symbol} review={r} />)}
        </div>
    );
}
