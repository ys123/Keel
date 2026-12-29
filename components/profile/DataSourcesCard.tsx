import { useLocale, useTranslations } from 'next-intl';
import CronLastRun from '@/components/CronLastRun';
import StoredSymbolsTable from '@/components/profile/StoredSymbolsTable';
import { CandlestickChart } from 'lucide-react';
import type { MarketDataStatus } from '@/lib/market/data-status';

// System status (R16, R62), in Profile → data sources: one line per data source (name, whose key, when it last answered,
// OK / failing), then the stored daily bars (R54): the storage rule with "N/N updated today", category counts, a search
// box, filter pills and a 20-row table (StoredSymbolsTable), problems first.
// R72: bytes as MB / GB, one decimal
export const bytes = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

export default function DataSourcesCard({ status }: { status: MarketDataStatus }) {
    const t = useTranslations('BrokerConnectionCard');
    const tCron = useTranslations('CronLastRun');
    const locale = useLocale();
    const st = status.storage;
    const bars = status.bars;
    return (
        <ul className="row-list">
            <li id="daily-bars" className="flex items-start gap-3 px-3.5 py-3">
                <span className="bento-ico max-sm:hidden"><CandlestickChart /></span>
                <div className="min-w-0 flex-1">
                    <div className="profile-row justify-between">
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
                    <div className="profile-meter"><span style={{ width: `${bars.live ? 100 * bars.updated / bars.live : 0}%` }} /></div>
                    <StoredSymbolsTable key={status.checkedAt} initial={bars} plan={st.plan} cap={st.cap} />
                </div>
            </li>
        </ul>
    );
}
