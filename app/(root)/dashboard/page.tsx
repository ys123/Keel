import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getLedgers, type LedgerView } from '@/lib/actions/ledger.actions';
import { getPolicyState } from '@/lib/actions/policy.actions';
import { allocationForPositions, basketOf, defaultSymbol, settingsInForce } from '@/lib/policy';
import { getOrderGuide } from '@/lib/actions/order-settings.actions';
import { readStockCards } from '@/lib/stock-store';
import { countEtf } from '@/lib/overview/orders';
import { weekKey } from '@/lib/chart/series';
import HoldingGate from '@/components/overview/HoldingGate';
import { getMarketState } from '@/lib/actions/behavior.actions';
import Holdings from '@/components/overview/Holdings';
import { holdingCards } from '@/lib/overview/holdings';
import { connectToDatabase } from '@/database/mongoose';
import { userPrefModel } from '@/database/models/user-pref.model';
import { DEFAULT_WITHHOLDING } from '@/lib/chart/series';
import Account from '@/components/overview/Account';
import { cachedHistory } from '@/lib/overview/account-history';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { lastCompleteIndex, orderAdjustment, referenceFromBars } from '@/lib/market/reference';
import { sumTotals, valueLedger } from '@/lib/ledger/value';
import { getIbkrStatus } from '@/lib/actions/ibkr.actions';
import { getStoredLatest, storedSeries } from '@/lib/market/daily-bars';
import { assessFreshness } from '@/lib/market/freshness';
import { nowInNewYork, cycleOfDate } from '@/lib/nyse-calendar';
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
    const [funding, orderSettings, choices, reviews, pendingEvents, market] = await Promise.all([getFundingState(), getOrderSettings(), getBoundaryChoices(), getStockReviews(), getPendingEvents(), getMarketState()]);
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
    // No bars at all is "not fetched yet", not stale: assessFreshness flags both, the status line must not
    const staleList = fresh.filter((f) => f.stale && f.lastDate !== null);
    const noBarList = fresh.filter((f) => f.lastDate === null);

    const etfPositions = valueLedger(etfView?.entries ?? [], prices).positions;
    const { rows: holdingAllocation, missing } = allocationForPositions(policy.etfTargets, etfPositions);
    const symbol = defaultSymbol(policy, holdingAllocation);
    // Use the same cards as /plan without fetching quotes or base rates for a count.
    const [guide, cards] = await Promise.all([getOrderGuide(symbol), readStockCards(userId, new Date(), false).catch(() => [])]);
    const rows = bars[symbol] ?? [];
    const ref = referenceFromBars(symbol, rows, assessFreshness(rows.at(-1)?.date ?? null), new Date(), await orderAdjustment(symbol, rows.at(-1)?.date));
    // After the buy day, cycle.next may already be in another week or funding cycle.
    const week = guide.buyDate && cycleOfDate(guide.buyDate, new Set(orderSettings?.closed), funding.schedule);
    const thisWeek = week && guide.buyDate ? { ...week, next: guide.buyDate } : cycle;
    const etf = guide.noPortfolio || (basket.length > 1 && missing.length > 0) ? 0 : countEtf(thisWeek, orderSettings, policy, funding.schedule, choices, symbol, ref, guide);
    const completed = cycle?.dates.filter((d, i) => etfView?.entries.some(e =>
        e.kind === 'fill' && e.qty > 0 && e.amountCents < 0 && !e.reinvestment && e.effectiveDate >= d && weekKey(e.effectiveDate) === weekKey(d)
        && (!cycle.dates[i + 1] || e.effectiveDate < cycle.dates[i + 1]))) ?? [];

    const weekly = views.flatMap(v => v.entries.filter(e => e.kind === 'fill' && e.qty > 0 && e.amountCents < 0 && !e.reinvestment && e.effectiveDate <= today && weekKey(e.effectiveDate) === weekKey(today)));
    const prefs = await userPrefModel(await connectToDatabase()).findOne({ userId }).lean();
    const values = new Map<string, number | null>();
    for (const account of perAccount) for (const p of account.positions) {
        if (p.qty > 0) values.set(p.symbol, p.marketValueCents === null || values.get(p.symbol) === null ? null : (values.get(p.symbol) ?? 0) + p.marketValueCents);
    }
    const hidden = market.hidden || !!(prefs?.focusMode && prefs.focusHidesMarket);
    const holdings = hidden ? [] : await holdingCards(userId, views.flatMap(v => v.entries), values, holdingAllocation, bars, prefs?.withholdingRate ?? DEFAULT_WITHHOLDING);

    // R52 ① the status bar: merges the old broker reminder and the data-freshness panel (the per-symbol list is in
    // Profile → data sources)
    const status = overviewStatus({
        ibkr: ibkrStatus ? { connected: ibkrStatus.connected, token: ibkrStatus.connected ? ibkrStatus.token : undefined } : null,
        ibkrNeeded: ledgers.some((v) => v.portfolio.source === 'ibkr_flex'),
        pendingOrder: guide.placed && !guide.filled,
        firstImport: etfView && etfView.entries.length === 0
            ? { account: etfView.account, source: etfView.portfolio.source }
            : null,
        noBarSymbols: noBarList.map((f) => f.symbol),
        staleSymbols: staleList.map((f) => f.symbol),
        pendingEvents: pendingEvents.length,
    });

    return (
        <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4" data-overview>
            <div className="grid gap-4 min-[900px]:grid-cols-[minmax(0,1fr)_330px]">
                <NextStep cycle={cycle} today={today} status={status} etf={etf} stocks={cards.filter(c => c.status.kind === 'order' && c.funding?.blocked === null).length}
                    completed={completed} placed={guide.placed} filled={guide.filled} recorded={weekly.length} symbols={[...new Set(weekly.map(e => e.symbol))]} needsReview={weekly.length > 0 && (guide.placed || !guide.filled || guide.buyDate !== cycle?.next)} planKnown={!!cycle && guide.buyDate === cycle.next && !guide.failed && !guide.noPortfolio} notStarted={ledgers.every((v) => v.entries.length === 0)} />
                <Account totals={totals} names={perAccount.map(a => a.name)} points={points} asOf={Object.entries(bars).filter(([sym]) => values.has(sym)).map(([, rows]) => rows.at(-1)?.date).filter((d): d is string => !!d).sort()[0] ?? null} />
            </div>
            {values.size || hidden ? (
                <HoldingGate today={today} hidden={hidden} defer={cycle?.next === today && !guide.placed}>
                    <Holdings cards={holdings} initial={prefs?.overviewRange ?? 'held'} />
                </HoldingGate>
            ) : <p className="text-sm text-faint">{t('noHoldings')}</p>}
            {reviews.map(r => (
                <Link key={r.symbol} className="card px-4 py-3 text-sm" href={`/plan#review-${r.symbol}`}>
                    {t('reviewLink', { symbol: r.symbol })}
                </Link>
            ))}
        </div>
    );
}
