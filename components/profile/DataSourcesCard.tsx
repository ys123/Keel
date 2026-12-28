import { useLocale, useTranslations, useTimeZone } from 'next-intl';
import InfoTip from '@/components/ui/info-tip';
import CronLastRun from '@/components/CronLastRun';
import StoredSymbolsTable from '@/components/profile/StoredSymbolsTable';
import { CandlestickChart, Coins, LineChart, Waypoints } from 'lucide-react';
import type { MarketDataStatus } from '@/lib/market/data-status';
import type { ProviderHealth } from '@/lib/market/provider-health';
import { whenFormat } from '@/lib/display-time';

// System status (R16, R62), in Profile → data sources: one line per data source (name, whose key, when it last answered,
// OK / failing), then the stored daily bars (R54): the storage rule with "N/N updated today", category counts, a search
// box, filter pills and a 20-row table (StoredSymbolsTable), problems first.
// R72: bytes as MB / GB, one decimal
export const bytes = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

export default function DataSourcesCard({ status }: { status: MarketDataStatus }) {
    const t = useTranslations('BrokerConnectionCard');
    const tCron = useTranslations('CronLastRun');
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const when = (iso: string) => new Date(iso).toLocaleString(locale, whenFormat(timeZone));
    const st = status.storage;
    const keyText = (k: 'user' | 'server' | 'none') => (k === 'user' ? t('keyUser') : k === 'server' ? t('keyServer') : t('keyNone'));
    const u = status.tiingoUsage;
    const failing = (h: ProviderHealth) => !!h.lastFailureAt && (!h.lastSuccessAt || h.lastFailureAt > h.lastSuccessAt);

    const sources = [
        { name: 'Tiingo', icon: Waypoints, how: t('tiingoHow'), key: status.keys.tiingo, health: status.health.tiingo, extra: `${t('tiingoUsage', { hour: u.hour, hourly: u.hourlyBudget, day: u.day, daily: u.dailyBudget })}${u.plan === 'power' ? ' · Power' : ''}` },
        { name: 'Finnhub', icon: LineChart, how: t('finnhubHow'), key: status.keys.finnhub, health: status.health.finnhub, extra: null },
        { name: 'Alpha Vantage', icon: Coins, how: t('alphaVantageHow'), key: status.keys.alphavantage, health: status.health.alphavantage, extra: null },
    ];
    const bars = status.bars;

    return (
        <ul className="row-list">
            {sources.map(({ name, icon: Icon, how, key, health, extra }) => {
                const down = failing(health);
                return (
                    <li key={name} className="flex items-center gap-3 px-3.5 py-2.5" data-source={name}>
                        <span className="bento-ico"><Icon /></span>
                        <p className="min-w-0 flex-1 truncate text-[12.5px] text-faint">
                            <span className="mr-1 inline-flex items-center gap-1 align-middle text-[14px] font-semibold text-foreground">{name}<InfoTip label={name}>{how}{extra ? ` ${extra}` : ''}</InfoTip></span>
                            {keyText(key)}
                            {' · '}
                            {down
                                ? t('lastFailure', { time: when(health.lastFailureAt!), error: health.lastError ?? '' })
                                : health.lastSuccessAt ? t('lastSuccess', { time: when(health.lastSuccessAt) }) : t('noSuccessYet')}
                        </p>
                        <span className={`pill ${key === 'none' || down ? 'is-down' : health.lastSuccessAt ? 'is-up' : ''}`}>
                            {key === 'none' ? t('keyNone') : down ? t('healthDown') : health.lastSuccessAt ? t('healthOk') : t('healthNever')}
                        </span>
                    </li>
                );
            })}
            <li id="daily-bars" className="flex items-start gap-3 px-3.5 py-3">
                <span className="bento-ico"><CandlestickChart /></span>
                <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                        <p className="font-semibold" data-testid="storage-rule">{t(`storageRule_${st.plan}`, { cap: st.cap })}</p>
                        <span className={`pill ${bars.updated === bars.live ? 'is-up' : 'is-down'}`} data-testid="bars-updated">{t('bars.updatedPill', { updated: bars.updated, live: bars.live })}</span>
                    </div>
                    <p className="text-[12px] text-faint tabular-nums">{t('storageCounts', { stored: st.stored, updated: st.updatedToday })} · {t('marketDataHow', { date: status.expected })}</p>
                    <p className="text-[12px] text-faint" data-testid="fill-run">{t('fillRun')} · <CronLastRun at={status.lastFillRunAt} usual={tCron('barsTime')} /></p>
                    {status.lastFillRunFailed && <p className="text-amber-400 text-sm" data-testid="fill-run-failed">{t('fillFailed')}</p>}
                    {status.usage && (
                        <p className={`text-[12px] tabular-nums ${status.usage.warn ? 'text-warn' : 'text-faint'}`} data-testid="storage-usage">
                            {t('storageUsage', { docs: status.usage.docs.toLocaleString(locale), size: bytes(status.usage.storageBytes), index: bytes(status.usage.indexBytes) })}
                            {status.usage.warn && <> · <span data-testid="storage-usage-warn">{t('storageUsageWarn')}</span></>}
                        </p>
                    )}
                    {st.full && <p className="text-[12px] text-down" data-testid="storage-full">{t('storageFull', { cap: st.cap })}</p>}
                    <StoredSymbolsTable initial={bars} plan={st.plan} cap={st.cap} />
                </div>
            </li>
        </ul>
    );
}
