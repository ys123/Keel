import InfoTip from '@/components/ui/info-tip';
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import Panel from "@/components/Panel";
import FocusNotice from "@/components/FocusNotice";
import { Suspense } from "react";
import WatchWorkspace from "@/components/chart/WatchWorkspace";
import MarketSearch from "@/components/market/MarketSearch";
import RecoveryPrompt from "@/components/market/RecoveryPrompt";
import { getMarketState } from "@/lib/actions/behavior.actions";
import { readWatchData, type WatchData } from "@/lib/chart/store";
import { requireUserIdForRead } from "@/lib/better-auth/auth";
import { readLayerFundamentals, readLayerRefs, readWatchLayout, readWatchTemplates } from "@/lib/chart/watch-layout-store";
import { readDrawings } from "@/lib/chart/drawings-store";

export async function generateMetadata() {
    const t = await getTranslations('Market');
    return { title: `${t('metaTitle')} | Keel` };
}

// Read here, not through the getWatchData action: a page view isn't a lookup the browser made, so it doesn't count
// against that action's rate limit. R68: the symbols the user left on the page last time, else QQQI, QQQ and the basket.
async function Workspace({ defaults, noData }: { defaults: string[]; noData: string }) {
    const userId = await requireUserIdForRead();
    const layout = await readWatchLayout(userId);
    const symbols = layout.compare.length ? layout.compare : defaults;
    const one = layout.mode === 'single' && layout.symbol && !symbols.includes(layout.symbol) ? layout.symbol : null;
    const [series, single, refs] = await Promise.all([
        Promise.all(symbols.map((s) => readWatchData(userId, s).catch(() => null))).then((all) => all.filter((d): d is WatchData => d !== null)),
        one ? readWatchData(userId, one).catch(() => null) : Promise.resolve(null),
        readLayerRefs(userId, layout),
    ]);
    const [main, ...peers] = series.length ? series : single ? [single] : [];
    const [drawings, fundamentals, templates] = main ? await Promise.all([readDrawings(userId, (single ?? main).symbol), readLayerFundamentals(layout, single ?? main), readWatchTemplates(userId)]) : [[], null, []];
    return main ? <WatchWorkspace context="market" data={main} peers={peers} singleData={single} layout={layout} refs={refs} drawings={drawings} fundamentals={fundamentals} templates={templates} /> : <p className="p-6 text-[13px] text-faint">{noData}</p>;
}

// R30/R68: the watch page. A symbol search and the last eight symbols opened (each to its stock page's watch view), and
// one chart panel (WatchWorkspace) with a mode icon: single, compare (first visit: QQQI and QQQ, plus the other ETFs of
// the basket), grid, timeframes. No order card, limit or order link; no alerts or notifications. Under focus mode
// (when the user chose so) it shows the focus notice.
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

                <Panel>
                    {/* Test report BUG-20: the page shows at once, the chart area pulses until the series are read */}
                    <Suspense fallback={<div style={{ height: 420 /* WATCH_HEIGHT, a client module's constant */ }} className="m-3.5 animate-pulse rounded-lg bg-hover/60" aria-busy="true" data-compare-loading />}>
                        <Workspace defaults={state.compare} noData={t('noData')} />
                    </Suspense>
                </Panel>
            </div>
        </>
    );
}
