import InfoTip from '@/components/ui/info-tip';
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import Panel from "@/components/Panel";
import FocusNotice from "@/components/FocusNotice";
import { Suspense } from "react";
import WatchChart from "@/components/chart/WatchChart";
import WatchSessionBeacon from "@/components/chart/WatchSessionBeacon";
import MarketSearch from "@/components/market/MarketSearch";
import RecoveryPrompt from "@/components/market/RecoveryPrompt";
import { getMarketState } from "@/lib/actions/behavior.actions";
import { readWatchData, type WatchData } from "@/lib/chart/store";
import { requireUserIdForRead } from "@/lib/better-auth/auth";

export async function generateMetadata() {
    const t = await getTranslations('Market');
    return { title: `${t('metaTitle')} | OpenStock` };
}

// Read here, not through the getWatchData action: a page view isn't a lookup the browser made, so it doesn't count
// against that action's rate limit
async function CompareChart({ symbols, noData }: { symbols: string[]; noData: string }) {
    const userId = await requireUserIdForRead();
    const series = (await Promise.all(symbols.map((s) => readWatchData(userId, s).catch(() => null)))).filter((d): d is WatchData => d !== null);
    const [main, ...peers] = series;
    return main ? <WatchChart data={main} peers={peers} /> : <p className="p-6 text-[13px] text-faint">{noData}</p>;
}

// R30: the watch page. A symbol search and the last eight symbols opened (each to its stock page's watch view), and
// one comparison chart: QQQI and QQQ, plus the other ETFs of the basket. No order card, limit or order link; no
// alerts, notifications, movers or indicators. Under focus mode (when the user chose so) it shows the focus notice.
export default async function MarketPage() {
    const [state, t] = await Promise.all([getMarketState(), getTranslations('Market')]);
    if (state.hidden) {
        return (
            <>
                <header className="page-head"><div><h1 className="page-title">{t('title')}</h1></div></header>
                <FocusNotice />
            </>
        );
    }

    return (
        <>
            <WatchSessionBeacon path="/market" />
            <header className="page-head flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 className="page-title flex items-center gap-1">{t('title')}<InfoTip label={t('title')} guide="page-market">{t('sub')}</InfoTip></h1>
                </div>
                <MarketSearch />
            </header>

            <div className="flex flex-col gap-4">
                {state.ask && <RecoveryPrompt />}

                <section className="flex flex-wrap items-center gap-2 text-[12.5px]" aria-label={t('recent')} data-recent>
                    <span className="text-faint">{t('recent')}</span>
                    {state.recent.length === 0 ? <span className="text-faint">{t('recentNone')}</span> : state.recent.map((s) => (
                        <Link key={s} href={`/stocks/${encodeURIComponent(s)}?view=watch`} className="mono pill h-7 px-2.5">{s}</Link>
                    ))}
                </section>

                <Panel title={t('compareTitle')} sub={t('compareSub')}>
                    {/* Test report BUG-20: the page shows at once, the chart area pulses until the series are read */}
                    <Suspense fallback={<div style={{ height: 420 /* WATCH_HEIGHT, a client module's constant */ }} className="m-3.5 animate-pulse rounded-lg bg-hover/60" aria-busy="true" data-compare-loading />}>
                        <CompareChart symbols={state.compare} noData={t('noData')} />
                    </Suspense>
                </Panel>
            </div>
        </>
    );
}
