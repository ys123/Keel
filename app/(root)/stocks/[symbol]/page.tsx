import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { usSymbolExists } from "@/lib/actions/finnhub.actions";
import { LineChart } from "lucide-react";
import { getTranslations } from "next-intl/server";
import StockHeader, { StockHeaderSkeleton } from "@/components/stocks/StockHeader";
import DecisionChart, { CHART_HEIGHT } from "@/components/chart/DecisionChart";
import WatchWorkspace from "@/components/chart/WatchWorkspace";
import { readLayerFundamentals, readLayerRefs, readWatchLayout, readWatchTemplates } from "@/lib/chart/watch-layout-store";
import { readDrawings } from "@/lib/chart/drawings-store";
import ViewToggle from "@/components/chart/ViewToggle";
import Panel from "@/components/Panel";
import { TipText } from "@/components/ui/info-tip";
import { getEtfProfile, getFinancials, hasFinancialsSource } from '@/lib/actions/fundamentals.actions';
import { SOURCE_NAMES } from '@/lib/actions/fundamentals.helpers';
import FinancialsTable from "@/components/stocks/FinancialsTable";
import { EtfFactsCard, EtfHoldingsCard } from "@/components/stocks/EtfProfileCards";
import OwnershipTab from "@/components/stocks/OwnershipTab";
import { basketInForce, isFund } from '@/lib/market/is-fund';
import { EtfPreCheckDetails } from '@/components/etf/EtfPreCheckCard';
import DividendsCard from "@/components/stocks/DividendsCard";
import { getDividendSummary } from '@/lib/actions/dividends.actions';
import { hasFinnhubCompanyData } from '@/lib/markets';
import FocusNotice from '@/components/FocusNotice';
import { getFocusMode } from '@/lib/actions/behavior.actions';
import StockPlanPanel from '@/components/stocks/StockPlanPanel';
import { getStockPanel } from '@/lib/actions/stock-plan.actions';
import { getChartData, getPlanStatus, getStockLimit } from '@/lib/actions/chart.actions';
import { readWatchData } from '@/lib/chart/store';
import { getAuthoritativeSession, requireUserIdForRead } from '@/lib/better-auth/auth';
import { resolveView, type ChartView } from '@/lib/chart/view';
import { getBaseRates } from '@/lib/market/base-rates';

// Payout history from Tiingo's daily bars (divCash on each ex-date). Outside the US we can't tell "no dividend" from
// "no data", so show nothing.
async function Dividends({ symbol }: { symbol: string }) {
    if (!hasFinnhubCompanyData(symbol)) return null;
    const [summary, t] = await Promise.all([getDividendSummary(symbol), getTranslations('StockPage')]);
    if (!summary) return null;
    return (
        <Panel title={t('dividendsTitle')} info={t('viaSource', { source: 'Tiingo' })}>
            <DividendsCard summary={summary} />
        </Panel>
    );
}

// R26: "my plan" (R52: right under the price on the decision view, folded at the end of the watch view): the stock plan (part of the investment policy) and the reason card. US stocks only.
// R29: out of the plan it stays, folded, under a title that says joining the plan waits out the cooling-off period.
async function MyPlan({ symbol, inPlan, coolingDays }: { symbol: string; inPlan: boolean; coolingDays: number }) {
    if (!hasFinnhubCompanyData(symbol)) return null;
    const [panel, t] = await Promise.all([getStockPanel(symbol).catch(() => null), getTranslations('StockPlan')]);
    if (!panel) return null;
    if (!inPlan) {
        return (
            <section id="my-plan" className="hatch">
                <details className="card" data-plan-collapsed>
                    <summary className="cursor-pointer select-none p-4 text-[13.5px] font-semibold">{t('collapsedTitle', { days: coolingDays })}</summary>
                    <div className="border-t border-border">
                        <StockPlanPanel panel={panel} />
                    </div>
                </details>
            </section>
        );
    }
    return (
        <Panel id="my-plan" title={t('title')} info={<><TipText>{t('sub')}</TipText><TipText>{t('info')}</TipText></>} guide="stock-rules">
            <StockPlanPanel panel={panel} />
        </Panel>
    );
}

// Annual income statement from Alpha Vantage (cached a day) when a key is set and it has the data; nothing otherwise
async function Financials({ symbol, folded }: { symbol: string; folded: boolean }) {
    const financials = await hasFinancialsSource() ? await getFinancials(symbol) : null;
    if (!financials) return null;
    const t = await getTranslations('StockPage');
    return folded ? <Reference>{financialsPanel(t, financials)}</Reference> : financialsPanel(t, financials);
}
const financialsPanel = (t: Awaited<ReturnType<typeof getTranslations<'StockPage'>>>, financials: NonNullable<Awaited<ReturnType<typeof getFinancials>>>) => (
        <Panel title={t('financialsTitle')} info={t('financialsTableSub', { source: SOURCE_NAMES[financials.source] })}>
            <FinancialsTable financials={financials} />
        </Panel>
);

// R52: on the decision view the fund facts, holdings and income statement are reference material, folded at the end
async function Reference({ children }: { children: React.ReactNode }) {
    const t = await getTranslations('StockPage');
    return (
        <details className="hatch group" data-reference>
            <summary className="section-head cursor-pointer select-none list-none">
                <span className="section-title">{t('referenceTitle')}</span>
                <span className="text-[12px] text-faint group-open:hidden">{t('referenceShow')}</span>
            </summary>
            <div className="flex flex-col gap-4">{children}</div>
        </details>
    );
}

// Fundamentals: an ETF gets its top holdings (incl. option legs) beside fund facts and sector weights (Alpha Vantage
// ETF_PROFILE, cached a week); a stock gets its annual income statement (Alpha Vantage, cached a day).
// R30: on the watch view an ETF's holdings sit in the chart's "holdings" tab, so only the facts stay here.
async function FundamentalsBand({ symbol, view }: { symbol: string; view: ChartView }) {
    const isEtf = await isFund(symbol);
    if (!isEtf) return <Financials symbol={symbol} folded={view === 'plan'} />;
    const etf = await getEtfProfile(symbol);
    const e = await getTranslations('EtfProfile');
    if (view === 'watch') {
        // R57: an ETF outside the basket can open the pre-add check here (folded, loaded only when opened)
        const outside = !(await basketInForce().catch(() => [] as string[])).includes(symbol);
        return (
            <>
                {etf && (
                    <Panel title={e('factsTitle')} info={<><TipText>{e('viaAlphaVantage')}</TipText><TipText>{e('factsInfo')}</TipText></>}>
                        <EtfFactsCard profile={etf} />
                    </Panel>
                )}
                {outside && <EtfPreCheckDetails symbol={symbol} />}
            </>
        );
    }
    if (!etf) return null;
    return (
        <Reference>
            <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(340px,400px)]">
                <Panel title={e('holdingsTitle')} info={e('holdingsSub')}>
                    <EtfHoldingsCard profile={etf} />
                </Panel>
                <Panel title={e('factsTitle')} info={<><TipText>{e('viaAlphaVantage')}</TipText><TipText>{e('factsInfo')}</TipText></>}>
                    <EtfFactsCard profile={etf} />
                </Panel>
            </div>
        </Reference>
    );
}

// R28: the price chart, drawn here from stored Tiingo daily bars (no outside chart script). No bars (a market Tiingo
// doesn't cover, or Tiingo has nothing): a plain empty state. R29: the decision chart for a symbol in the plan, the
// watch chart otherwise or on request; the watch view gets no ledger data, limit or base rates.
async function PriceSection({ symbol, view, inPlan }: { symbol: string; view: ChartView; inPlan: boolean }) {
    // The watch view reads no ledger and works out no normal range (it shows neither)
    const load = view === 'watch'
        ? requireUserIdForRead().then(async (userId) => {
            const [d, layout] = await Promise.all([readWatchData(userId, symbol), readWatchLayout(userId)]);
            if (!d) return null;
            const [refs, drawings, templates, fundamentals] = await Promise.all([readLayerRefs(userId, layout), readDrawings(userId, symbol), readWatchTemplates(userId), readLayerFundamentals(layout, d)]);
            return { kind: 'watch' as const, d, layout, refs, drawings, templates, fundamentals };
        }).catch(() => null)
        : getChartData(symbol).then((d) => (d ? { kind: 'plan' as const, d } : null));
    const [loaded, t] = await Promise.all([load, getTranslations('Chart')]);
    const toggle = <ViewToggle symbol={symbol} view={view} inPlan={inPlan} />;
    if (!loaded) {
        return (
            <Panel title={t('title')} action={toggle}>
                <div className="empty-state py-14" data-chart="empty">
                    <span className="empty-icon"><LineChart className="size-5" /></span>
                    <h3>{t('noBarsTitle')}</h3>
                    <p className="max-w-80 text-[13px]">{t('noBarsBody')}</p>
                </div>
            </Panel>
        );
    }
    if (loaded.kind === 'watch') {
        const data = loaded.d;
        const etf = data.isFund ? await getEtfProfile(symbol).catch(() => null) : null;
        // R77: a US company gets a tab with its 13F holders and peers, read when the tab is opened
        const ownership = !data.isFund && hasFinnhubCompanyData(symbol) ? <OwnershipTab symbol={symbol} /> : undefined;
        return (
            <Panel title={t('title')} action={toggle}>
                <WatchWorkspace context="stock" data={data} layout={loaded.layout} refs={loaded.refs} drawings={loaded.drawings} templates={loaded.templates} fundamentals={loaded.fundamentals} holdings={etf ? <EtfHoldingsCard profile={etf} /> : undefined} ownership={ownership} />
            </Panel>
        );
    }
    const data = loaded.d;
    const [rates, stockLimit] = await Promise.all([
        getBaseRates(symbol).catch(() => null),
        data.isFund ? Promise.resolve(null) : getStockLimit(symbol),
    ]);
    return (
        <Panel title={t('title')} sub={t('decisionSub')} action={toggle}>
            <DecisionChart data={data} stockLimit={stockLimit} rates={rates} />
        </Panel>
    );
}

function PriceSectionSkeleton() {
    return (
        <Panel title="">
            <div style={{ height: CHART_HEIGHT + 80 }} className="animate-pulse rounded-lg bg-hover/60" aria-busy="true" />
        </Panel>
    );
}

// Test report BUG-19: "<symbol> | Keel"
export async function generateMetadata({ params }: { params: Promise<{ symbol: string }> }) {
    const { symbol } = await params;
    return { title: `${decodeURIComponent(symbol).toUpperCase().slice(0, 20)} | Keel` };
}

// The stock page holds only what a buy decision needs: the header with the live price, the chart (decision view for a
// symbol in the plan, watch view otherwise; R29), dividends, and the fund's holdings or the company's income statement. No technical indicators, sentiment or scored news.
export default async function StockDetails({ params, searchParams }: StockDetailsPageProps) {
    // Page and layout render concurrently. Authenticate before starting any provider lookup.
    if (!(await getAuthoritativeSession())?.user) redirect('/sign-in');
    const { symbol: rawSymbol } = await params;
    const requested = (await searchParams)?.view;
    const symbol = decodeURIComponent(rawSymbol).toUpperCase();
    // Test report BUG-14: a US symbol Finnhub doesn't list (and can't quote) is a 404, not a page you can watch.
    // Unknown (no key, list not loaded, outside the US) still opens, with the usual "no data" notes.
    if (!/^[A-Z0-9.:^=-]{1,20}$/.test(symbol) || (await usSymbolExists(symbol).catch(() => null)) === false) notFound();

    if (await getFocusMode()) {
        return (
            <>
                <header className="page-head"><div><h1 className="page-title mono">{symbol}</h1></div></header>
                <FocusNotice />
            </>
        );
    }

    const status = await getPlanStatus(symbol);
    const view = resolveView(status.inPlan, requested);

    return (
        <>
            <Suspense fallback={<StockHeaderSkeleton />}>
                <StockHeader symbol={symbol} />
            </Suspense>

            {/* R52: decision view = price → my plan (this week's order, cost) → decision chart → dividends → reference
                (folded). Watch view = price → watch chart → dividends → fund facts / income statement; "my plan" only
                as the folded "add to the plan" section at the end (R29/R30 unchanged). */}
            <div className="flex flex-col gap-4">
                {view === 'plan' && (
                    <Suspense fallback={null}>
                        <MyPlan symbol={symbol} inPlan={status.inPlan} coolingDays={status.coolingDays} />
                    </Suspense>
                )}

                <Suspense fallback={<PriceSectionSkeleton />}>
                    <PriceSection symbol={symbol} view={view} inPlan={status.inPlan} />
                </Suspense>

                <Suspense fallback={null}>
                    <Dividends symbol={symbol} />
                </Suspense>

                <Suspense fallback={null}>
                    <FundamentalsBand symbol={symbol} view={view} />
                </Suspense>

                {view === 'watch' && (
                    <Suspense fallback={null}>
                        <MyPlan symbol={symbol} inPlan={status.inPlan} coolingDays={status.coolingDays} />
                    </Suspense>
                )}
            </div>
        </>
    );
}
