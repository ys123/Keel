import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getLedgers, type LedgerView } from '@/lib/actions/ledger.actions';
import { getPolicyState } from '@/lib/actions/policy.actions';
import { allocationVsTargets, basketOf, defaultSymbol, settingsInForce } from '@/lib/policy';
import { getOrderGuide } from '@/lib/actions/order-settings.actions';
import { readStockCards } from '@/lib/stock-store';
import { countEtf } from '@/lib/overview/orders';
import { weekKey } from '@/lib/chart/series';
import Holdings from '@/components/overview/Holdings';
import { holdingCards } from '@/lib/overview/holdings';
import { connectToDatabase } from '@/database/mongoose';
import { userPrefModel } from '@/database/models/user-pref.model';
import { DEFAULT_WITHHOLDING } from '@/lib/chart/series';
import Account from '@/components/overview/Account';
import { cachedHistory } from '@/lib/overview/account-history';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { lastCompleteIndex, referenceFromBars } from '@/lib/market/reference';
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
import NextStep from '@/components/overview/NextStep';

export async function generateMetadata() {
    const t = await getTranslations('Dashboard');
    return { title: `${t('title')} | Keel` };
}

export default async function Dashboard() {
    const t = await getTranslations('Dashboard');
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
    const policy = settingsInForce((await getPolicyState()).current);
    const basket = basketOf(policy);
    const [userId, bars, latest] = await Promise.all([
        requireUserIdForRead(), storedSeries([...new Set([...symbols, ...basket])]),
        getStoredLatest([...new Set([...schwabHeld, ...basket])]),
    ]);
    for (const rows of Object.values(bars)) rows.length = lastCompleteIndex(rows) + 1;
    const prices = Object.fromEntries(Object.entries(bars).map(([s, rows]) => [s, rows.at(-1)?.close]));
    const points = cachedHistory(userId, views.map(v => v.entries), bars, today);
    const perAccount = views.map(v => ({ name: v.portfolio.name, ...valueLedger(v.entries, prices) }));
    const totals = perAccount.length ? sumTotals(perAccount.map((a) => a.totals)) : null;
    const fresh = Object.entries(latest).map(([symbol, row]) => ({ symbol, ...assessFreshness(row?.date ?? null) }));
    const staleList = fresh.filter((f) => f.stale);

    const allocation = allocationVsTargets(policy.etfTargets, Object.fromEntries(
        valueLedger(etfView?.entries ?? [], prices).positions.map(p => [p.symbol, p.marketValueCents ?? 0])));
    const symbol = defaultSymbol(policy, allocation);
    // Use the same cards as /plan without fetching quotes or base rates for a count.
    const [guide, cards] = await Promise.all([getOrderGuide(symbol), readStockCards(userId, new Date(), false)]);
    const rows = bars[symbol] ?? [];
    const ref = referenceFromBars(symbol, rows, assessFreshness(rows.at(-1)?.date ?? null));
    const etf = guide.noPortfolio ? 0 : countEtf(cycle, orderSettings, policy, funding.schedule, choices, symbol, ref);
    const completed = cycle?.dates.filter(d => etfView?.entries.some(e =>
        e.kind === 'fill' && e.qty > 0 && e.effectiveDate >= d && weekKey(e.effectiveDate) === weekKey(d))) ?? [];

    const prefs = await userPrefModel(await connectToDatabase()).findOne({ userId }).lean();
    const values = new Map<string, number | null>();
    for (const account of perAccount) for (const p of account.positions) {
        if (p.qty > 0) values.set(p.symbol, p.marketValueCents === null ? null : (values.get(p.symbol) ?? 0) + p.marketValueCents);
    }
    const holdings = await holdingCards(userId, views.flatMap(v => v.entries), values, allocation, bars, prefs?.withholdingRate ?? DEFAULT_WITHHOLDING);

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
                <NextStep cycle={cycle} today={today} status={status} etf={etf} stocks={cards.filter(c => c.status.kind === 'order').length}
                    completed={completed} placed={guide.placed} filled={guide.filled} />
                <Account totals={totals} names={perAccount.map(a => a.name)} points={points} />
            </div>
            <Holdings cards={holdings} initial={prefs?.overviewRange ?? 'held'} />
            {reviews.map(r => (
                <Link key={r.symbol} className="card px-4 py-3 text-sm" href={`/plan#review-${r.symbol}`}>
                    {t('reviewLink', { symbol: r.symbol })}
                </Link>
            ))}
        </div>
    );
}
