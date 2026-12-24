import InfoTip from '@/components/ui/info-tip';
import { getTranslations } from "next-intl/server";
import Panel from "@/components/Panel";
import FocusNotice from "@/components/FocusNotice";
import { Suspense } from "react";
import WatchWorkspace from "@/components/chart/WatchWorkspace";
import MarketSearch from "@/components/market/MarketSearch";
import RecoveryPrompt from "@/components/market/RecoveryPrompt";
import { getMarketState } from "@/lib/actions/behavior.actions";
import { readWatchData, type WatchData } from "@/lib/chart/store";
import { readHoldingStart } from '@/lib/chart/holding-start';
import { requireUserIdForRead } from "@/lib/better-auth/auth";
import { readLayerFundamentals, readLayerRefs, readWatchLayout, readWatchTemplates } from "@/lib/chart/watch-layout-store";
import { readDrawings } from "@/lib/chart/drawings-store";
import { layoutFromQuery, type ViewQuery } from "@/lib/chart/watch-url";

export async function generateMetadata() {
    const t = await getTranslations('Market');
    return { title: `${t('metaTitle')} | Keel` };
}

// Read here, not through the getWatchData action: a page view isn't a lookup the browser made, so it doesn't count
// against that action's rate limit. R68: the symbols the user left on the page last time, else QQQI, QQQ and the basket.
async function Workspace({ defaults, noData, query }: { defaults: string[]; noData: string; query: ViewQuery }) {
    const userId = await requireUserIdForRead();
    // R80: a link's view wins over the stored one, and opening it doesn't change the stored one
    const { layout, page, fromUrl } = layoutFromQuery(await readWatchLayout(userId), query, defaults);
    const symbols = layout.compare.length ? layout.compare : defaults;
    const one = (layout.mode === 'single' || layout.mode === 'gallery') && layout.symbol && !symbols.includes(layout.symbol) ? layout.symbol : null;
    const [series, single, refs] = await Promise.all([
        Promise.all(symbols.map((s) => readWatchData(userId, s).catch(() => null))).then((all) => all.filter((d): d is WatchData => d !== null)),
        one ? readWatchData(userId, one).catch(() => null) : Promise.resolve(null),
        readLayerRefs(userId, layout),
    ]);
    const [main, ...peers] = series.length ? series : single ? [single] : [];
    const [drawings, templates, fundamentals] = main ? await Promise.all([readDrawings(userId, (single ?? main).symbol), readWatchTemplates(userId), readLayerFundamentals(layout, single ?? main)]) : [[], [], null];
    const selected = single ?? series.find(d => d.symbol === layout.symbol) ?? main;
    const selectedData = selected && layout.mode === 'single'
        ? { ...selected, firstBuy: await readHoldingStart(userId, selected.symbol).catch(() => null) }
        : single;
    return main ? <WatchWorkspace context="market" data={main} peers={peers} singleData={selectedData} layout={layout} refs={refs} drawings={drawings} templates={templates} fundamentals={fundamentals} persist={!fromUrl} gridPage={page ?? undefined} /> : <p className="p-6 text-[13px] text-faint">{noData}</p>;
}

// R30/R68: the watch page. A symbol search (focused and empty: the last eight symbols opened, R80), and
// one chart panel (WatchWorkspace) with a mode icon: single, compare (first visit: QQQI and QQQ, plus the other ETFs of
// the basket), grid, timeframes. No order card, limit or order link; no alerts or notifications. Under focus mode
// (when the user chose so) it shows the focus notice.
export default async function MarketPage({ searchParams }: { searchParams?: Promise<ViewQuery> } = {}) {
    const query: ViewQuery = (await searchParams) ?? {};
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
                <MarketSearch recent={state.recent} />
            </header>

            <div className="flex flex-col gap-4">
                {state.ask && <RecoveryPrompt />}

                <Panel>
                    {/* Test report BUG-20: the page shows at once, the chart area pulses until the series are read */}
                    <Suspense fallback={<div style={{ height: 420 /* WATCH_HEIGHT, a client module's constant */ }} className="m-3.5 animate-pulse rounded-lg bg-hover/60" aria-busy="true" data-compare-loading />}>
                        <Workspace defaults={state.compare} noData={t('noData')} query={query} />
                    </Suspense>
                </Panel>
            </div>
        </>
    );
}
