import InfoTip from '@/components/ui/info-tip';
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import Panel from "@/components/Panel";
import FocusNotice from "@/components/FocusNotice";
import WatchWorkspace from "@/components/chart/WatchWorkspace";
import MarketSearch from "@/components/market/MarketSearch";
import RecoveryPrompt from "@/components/market/RecoveryPrompt";
import { getMarketState } from "@/lib/actions/behavior.actions";
import { readWatchData, type WatchData } from "@/lib/chart/store";
import { requireUserIdForRead } from "@/lib/better-auth/auth";
import { readWatchLayout } from "@/lib/chart/watch-layout-store";

export async function generateMetadata() {
    const t = await getTranslations('Market');
    return { title: `${t('metaTitle')} | OpenStock` };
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
    // Read here, not through the getWatchData action: a page view isn't a lookup the browser made, so it doesn't count
    // against that action's rate limit
    const userId = await requireUserIdForRead();
    const layout = await readWatchLayout(userId);
    // R68: the symbols the user left on the page last time, else QQQI, QQQ and the basket
    const symbols = layout.compare.length ? layout.compare : state.compare;
    const one = layout.mode === 'single' && layout.symbol && !symbols.includes(layout.symbol) ? layout.symbol : null;
    const [series, single] = await Promise.all([
        Promise.all(symbols.map((s) => readWatchData(userId, s).catch(() => null))).then((all) => all.filter((d): d is WatchData => d !== null)),
        one ? readWatchData(userId, one).catch(() => null) : Promise.resolve(null),
    ]);
    const [main, ...peers] = series.length ? series : single ? [single] : [];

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
                    {main ? <WatchWorkspace context="market" data={main} peers={peers} singleData={single} layout={layout} /> : <p className="p-6 text-[13px] text-faint">{t('noData')}</p>}
                </Panel>
            </div>
        </>
    );
}
