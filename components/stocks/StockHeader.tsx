import Link from "next/link";
import { alertsEnabled } from "@/lib/market-data";
import { Bell, CalendarClock, Gauge, Landmark, MoveVertical } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import WatchlistButton from "@/components/WatchlistButton";
import CreateAlertModal from "@/components/watchlist/CreateAlertModal";
import StockLivePrice from "@/components/stocks/StockLivePrice";
import { isStockInWatchlist } from "@/lib/actions/watchlist.actions";
import { getCompanyProfile, getLiveQuotes } from "@/lib/actions/finnhub.actions";
import { getEtfProfile } from "@/lib/actions/fundamentals.actions";
import { formatCompactMoney } from "@/lib/actions/fundamentals.helpers";
import { isFund } from "@/lib/market/is-fund";
import { formatNumber, formatPrice, listingExchange } from "@/lib/utils";
import { hasFinnhubQuotes } from "@/lib/markets";

// Symbols Finnhub's free plan can't price (non-US listings): the symbol and its exchange, with no price.
async function UnpricedHeader({ symbol }: { symbol: string }) {
    const [isInWatchlist, t] = await Promise.all([isStockInWatchlist(symbol), getTranslations('StockHeader')]);
    const exchange = listingExchange(symbol);
    return (
        <section className="hatch">
            <div className="card flex flex-wrap items-center justify-between gap-4 p-4">
                <div className="min-w-0">
                    <h1 className="mono truncate text-xl font-bold tracking-[-0.02em]">{symbol}</h1>
                    <p className="text-[12.5px] text-faint">{[exchange, t('noQuote')].filter(Boolean).join(' · ')}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <WatchlistButton symbol={symbol} company={symbol} isInWatchlist={isInWatchlist} />
                    <span className="pill h-9 px-3" title={t('alertsHint')}>
                        <Bell /> {t('alertsScope')}
                    </span>
                </div>
            </div>
        </section>
    );
}

// Finnhub has no market cap for a fund; its net assets (Alpha Vantage ETF_PROFILE, cached a week and shared with the
// holdings band below) fill that slot instead. null for a stock, or without a key.
async function getFundNetAssets(symbol: string): Promise<number | null> {
    const isEtf = await isFund(symbol);
    return isEtf ? (await getEtfProfile(symbol))?.netAssets ?? null : null;
}

export default async function StockHeader({ symbol }: { symbol: string }) {
    if (!hasFinnhubQuotes(symbol)) return <UnpricedHeader symbol={symbol} />;

    const [isInWatchlist, quotes, profile, t] = await Promise.all([
        isStockInWatchlist(symbol),
        getLiveQuotes([symbol]),
        getCompanyProfile(symbol),
        getTranslations('StockHeader'),
    ]);
    const quote = quotes[symbol];
    const [netAssets, locale, te] = profile?.marketCapitalization
        ? [null, null, null]
        : await Promise.all([getFundNetAssets(symbol), getLocale(), getTranslations('EtfProfile')]);

    const currency = profile?.currency || 'USD';
    const company = profile?.name || symbol;
    const money = (value?: number) => (value ? formatPrice(value, currency) : '—');

    const stats = [
        { label: t('open'), icon: CalendarClock, value: money(quote?.o), hint: t('openHint') },
        { label: t('dayRange'), icon: MoveVertical, value: quote?.l && quote?.h ? `${money(quote.l)} – ${money(quote.h)}` : '—', hint: t('dayRangeHint') },
        { label: t('prevClose'), icon: Gauge, value: money(quote?.pc), hint: t('prevCloseHint') },
        netAssets && te
            ? { label: te('netAssets'), icon: Landmark, value: formatCompactMoney(netAssets, 'USD', locale ?? 'en'), hint: 'USD' }
            : { label: t('marketCap'), icon: Landmark, value: profile?.marketCapitalization ? formatNumber(profile.marketCapitalization) : '—', hint: currency },
    ];

    return (
        <section className="hatch">
            <div className="card flex flex-wrap items-center gap-x-6 gap-y-4 p-4">
                <div className="flex min-w-0 flex-1 basis-64 items-center gap-3">
                    {profile?.logo ? (
                        <span className="logo-well size-11">
                            {/* eslint-disable-next-line @next/next/no-img-element -- company logos come from any host; next.config allows no remote images on purpose */}
                            <img src={profile.logo} alt="" className="size-full object-contain p-1.5" />
                        </span>
                    ) : (
                        <span className="logo-well is-empty size-11">{symbol[0]}</span>
                    )}
                    <div className="min-w-0">
                        <h1 dir="auto" className="truncate text-xl font-bold tracking-[-0.03em]">{company}</h1>
                        <p className="mono truncate text-[12.5px] text-faint">
                            {[symbol, profile?.exchange, profile?.finnhubIndustry].filter(Boolean).join(' · ')}
                        </p>
                    </div>
                </div>

                <StockLivePrice symbol={symbol} initial={quote} currency={currency} />

                <div className="flex flex-wrap items-center gap-2">
                    <WatchlistButton symbol={symbol} company={company} isInWatchlist={isInWatchlist} />
                    {alertsEnabled ? <CreateAlertModal symbol={symbol} currentPrice={quote?.c} currency={currency}>
                        <button type="button" className="btn btn-primary"><Bell /> {t('setAlert')}</button>
                    </CreateAlertModal> : <>
                        <Link className="btn btn-primary" href={`/market?s=${encodeURIComponent(symbol)}&mode=single`}>{t('viewChart')}</Link>
                        <Link href="/watchlist#alerts" className="text-xs text-faint underline">{t('alertsPaused')}</Link>
                    </>}
                </div>
            </div>

            <div className="bento mt-[3px]">
                {stats.map(({ label, icon: Icon, value, hint }) => (
                    <div key={label} className="bento-tile gap-2.5">
                        <div className="bento-head"><span className="bento-ico"><Icon /></span>{label}</div>
                        <p className="num text-[17px] font-bold tracking-[-0.02em] [overflow-wrap:anywhere]">{value}</p>
                        <p className="text-[12px] text-faint">{hint}</p>
                    </div>
                ))}
            </div>
        </section>
    );
}

export function StockHeaderSkeleton() {
    return (
        <section className="hatch" aria-busy="true">
            <div className="card flex items-center gap-3 p-4">
                <span className="size-11 animate-pulse rounded-full bg-hover" />
                <span className="flex flex-col gap-2">
                    <span className="h-5 w-48 animate-pulse rounded-md bg-hover" />
                    <span className="h-3 w-32 animate-pulse rounded-md bg-hover" />
                </span>
                <span className="ms-auto h-8 w-36 animate-pulse rounded-md bg-hover" />
            </div>
            <div className="bento mt-[3px]">
                {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="bento-tile h-[104px]"><span className="h-full animate-pulse rounded-lg bg-hover/60" /></div>
                ))}
            </div>
        </section>
    );
}
