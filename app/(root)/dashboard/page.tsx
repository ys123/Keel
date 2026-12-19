import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { getLedgers, type LedgerView } from '@/lib/actions/ledger.actions';
import { basketInForce } from '@/lib/market/is-fund';
import Account from '@/components/overview/Account';
import { cachedHistory } from '@/lib/overview/account-history';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { lastCompleteIndex } from '@/lib/market/reference';
import { sumTotals, valueLedger } from '@/lib/ledger/value';
import { getIbkrStatus } from '@/lib/actions/ibkr.actions';
import { getStoredLatest, storedSeries } from '@/lib/market/daily-bars';
import { assessFreshness } from '@/lib/market/freshness';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { getFundingState } from '@/lib/actions/funding.actions';
import { getOrderSettings } from '@/lib/actions/order-settings.actions';
import { getBoundaryChoices } from '@/lib/actions/boundary.actions';
import { orderCycle } from '@/lib/boundary';
import { getStockReviews } from '@/lib/actions/stock-plan.actions';
import { getPendingEvents } from '@/lib/actions/events.actions';
import { overviewStatus } from '@/lib/overview/status';
import StatusBar from '@/components/StatusBar';

export async function generateMetadata() {
    const t = await getTranslations('Dashboard');
    return { title: `${t('title')} | Keel` };
}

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
    const symbols = [...new Set(views.flatMap((v) => v.entries.flatMap(e => e.kind === 'fill' ? [e.symbol] : [])))].sort();
    const etfView = ledgers.find((v) => v.portfolio.role === 'etf');
    const schwabHeld = etfView ? Object.keys(etfView.holdings.positions).filter((s) => etfView.holdings.positions[s] !== 0) : [];
    const basket = await basketInForce();
    const [userId, bars, latest] = await Promise.all([
        requireUserIdForRead(), storedSeries([...new Set([...symbols, ...basket])]),
        getStoredLatest([...new Set([...schwabHeld, ...basket])]),
    ]);
    for (const rows of Object.values(bars)) rows.length = lastCompleteIndex(rows) + 1;
    const prices = Object.fromEntries(Object.entries(bars).map(([s, rows]) => [s, rows.at(-1)?.close]));
    const points = cachedHistory(userId, views.map(v => v.entries), bars, today);
    const perAccount = views.map(v => ({ name: v.portfolio.name, totals: valueLedger(v.entries, prices).totals }));
    const totals = perAccount.length ? sumTotals(perAccount.map((a) => a.totals)) : null;
    const fresh = Object.entries(latest).map(([symbol, row]) => ({ symbol, ...assessFreshness(row?.date ?? null) }));
    const staleList = fresh.filter((f) => f.stale);

    const fmt = (s: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }) => {
        const [y, m, d] = s.split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale, { ...opts, timeZone: 'UTC' });
    };

    // R52 ① the status bar: merges the old broker reminder and the data-freshness panel (the per-symbol list is in
    // Profile → data sources)
    const status = overviewStatus({
        ibkr: ibkrStatus ? { connected: ibkrStatus.connected, token: ibkrStatus.connected ? ibkrStatus.token : undefined } : null,
        staleSymbols: staleList.map((f) => f.symbol),
        pendingEvents: pendingEvents.length,
    });

    return (
        <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4" data-overview>
            <div className="grid gap-4 min-[900px]:grid-cols-[minmax(0,1fr)_330px]">
                <section className="card min-w-0 p-5 min-[900px]:col-start-2 min-[900px]:row-start-1" data-next>
                    <StatusBar lines={status} />
                    <h2>{t('nextBuyTitle')}</h2>
                    <b>{cycle ? fmt(cycle.next) : '—'}</b>
                    <Link className="btn btn-primary w-full" href="/plan">{t('goPlan')}</Link>
                </section>
                <Account totals={totals} names={perAccount.map(a => a.name)} points={points} />
            </div>
            {reviews.map(r => (
                <Link key={r.symbol} className="card px-4 py-3 text-sm" href={`/plan#review-${r.symbol}`}>
                    {t('reviewLink', { symbol: r.symbol })}
                </Link>
            ))}
        </div>
    );
}
