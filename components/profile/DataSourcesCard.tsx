import { useLocale, useTranslations } from 'next-intl';
import InfoTip from '@/components/ui/info-tip';
import CronLastRun from '@/components/CronLastRun';
import { CandlestickChart, Coins, LineChart, Waypoints } from 'lucide-react';
import type { MarketDataStatus, SymbolDataStatus } from '@/lib/market/data-status';

// System status (R16), in Profile's right column: one row per data source with its key and when it last answered, and
// one row for the stored daily bars (R54): the storage rule in force, "N stored, M updated today", and the folded list
// of stored symbols (symbol, why, since when, newest bar, paused). Symbols with a problem (nothing stored, stale)
// always show under the summary.
export default function DataSourcesCard({ status }: { status: MarketDataStatus }) {
    const t = useTranslations('BrokerConnectionCard');
    const tCron = useTranslations('CronLastRun');
    const locale = useLocale();
    const when = (iso: string) => new Date(iso).toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    // Kept up to date (not paused, not shown from memory only)
    const live = status.symbols.filter((s): s is Exclude<SymbolDataStatus, { state: 'memory' }> => s.state !== 'memory' && !s.paused);
    const okCount = live.filter((s) => s.state === 'ok').length;
    // Nothing stored, stale, or the last request failed (R18)
    const problems = live.filter((s) => s.state !== 'ok' || s.failure);
    const st = status.storage;
    const keyPill = (k: 'user' | 'server' | 'none') => (k === 'user' ? t('keyUser') : k === 'server' ? t('keyServer') : t('keyNone'));
    const lastOk = (iso: string | null) => (iso ? t('lastSuccess', { time: when(iso) }) : t('noSuccessYet'));
    const u = status.tiingoUsage;

    const sources = [
        { name: 'Tiingo', icon: Waypoints, how: t('tiingoHow'), key: status.keys.tiingo, health: status.health.tiingo, extra: `${t('tiingoUsage', { hour: u.hour, hourly: u.hourlyBudget, day: u.day, daily: u.dailyBudget })}${u.plan === 'power' ? ' · Power' : ''}` },
        { name: 'Finnhub', icon: LineChart, how: t('finnhubHow'), key: status.keys.finnhub, health: status.health.finnhub, extra: null },
        { name: 'Alpha Vantage', icon: Coins, how: t('alphaVantageHow'), key: status.keys.alphavantage, health: status.health.alphavantage, extra: null },
    ];
    const line = (s: SymbolDataStatus) => {
        if (s.state === 'memory') {
            return (
                <li key={s.symbol} className="flex gap-2" data-symbol={s.symbol} data-memory="">
                    <span className="w-12 flex-none font-semibold">{s.symbol}</span>
                    <span className="min-w-0 text-faint">{t(`memoryOnly_${st.plan}`, { cap: st.cap })}</span>
                </li>
            );
        }
        return (
            <li key={s.symbol} className="flex gap-2" data-symbol={s.symbol}>
                <span className="w-12 flex-none font-semibold">{s.symbol}</span>
                <span className="min-w-0">
                    {s.origin && <span className="text-faint">{t(`storageOrigin.${s.origin}`)}{s.storedSince ? ` · ${t('storedSince', { date: s.storedSince })}` : ''} · </span>}
                    {s.state === 'empty'
                        ? !s.failure && <span className="text-down">{s.requested ? t('noHistory') : t('waitingFill')}</span>
                        : <span className={s.state === 'stale' && !s.paused ? 'text-down' : 'text-faint'}>{t('lastBar', { date: s.lastDate, close: s.lastClose.toFixed(2), bars: s.bars })}</span>}
                    {s.failure && (
                        <span className="text-down">{s.state === 'empty' ? '' : ' · '}{t('barFailure', { reason: t(`barReasons.${s.failure.reason}`), time: when(s.failure.at) })}</span>
                    )}
                    {s.paused && <span className="pill ml-1.5" data-paused="">{t('pausedTag')}</span>}
                </span>
            </li>
        );
    };

    return (
        <ul className="row-list">
            {sources.map(({ name, icon: Icon, how, key, health, extra }) => (
                <li key={name} className="flex items-start gap-3 px-3.5 py-3">
                    <span className="bento-ico"><Icon /></span>
                    <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-1 font-semibold">{name}<InfoTip label={name}>{how}</InfoTip></p>
                        <p className="text-[12px] text-faint">
                            {lastOk(health.lastSuccessAt)}
                            {health.lastFailureAt && (!health.lastSuccessAt || health.lastFailureAt > health.lastSuccessAt)
                                ? ` · ${t('lastFailure', { time: when(health.lastFailureAt), error: health.lastError ?? '' })}`
                                : ''}
                        </p>
                        {extra && <p className="text-[12px] text-faint tabular-nums">{extra}</p>}
                    </div>
                    <span className={`pill ${key === 'none' ? '' : 'is-up'}`}>{keyPill(key)}</span>
                </li>
            ))}
            <li id="daily-bars" className="flex items-start gap-3 px-3.5 py-3">
                <span className="bento-ico"><CandlestickChart /></span>
                <div className="min-w-0 flex-1">
                    <p className="font-semibold" data-testid="storage-rule">{t(`storageRule_${st.plan}`, { cap: st.cap })}</p>
                    <p className="text-[12px] text-faint tabular-nums">{t('storageCounts', { stored: st.stored, updated: st.updatedToday })} · {t('marketDataHow', { date: status.expected })}</p>
                    <p className="text-[12px] text-faint" data-testid="fill-run">{t('fillRun')} · <CronLastRun at={status.lastFillRunAt} usual={tCron('barsTime')} /></p>
                    {st.full && <p className="text-[12px] text-down" data-testid="storage-full">{t('storageFull', { cap: st.cap })}</p>}
                    {problems.length > 0 && <ul className="mt-1.5 grid gap-0.5 text-[12px] tabular-nums" data-testid="bars-problems">{problems.map(line)}</ul>}
                    {status.symbols.length > 0 && (
                        <details className="mt-1.5 text-[12px]">
                            <summary className="cursor-pointer text-faint">{t('storageList', { total: status.symbols.length })}</summary>
                            <ul className="mt-1 grid gap-0.5 tabular-nums">{status.symbols.map(line)}</ul>
                        </details>
                    )}
                </div>
                <span className={`pill ${okCount === live.length ? 'is-up' : 'is-down'}`}>{t('okCount', { ok: okCount, total: live.length })}</span>
            </li>
        </ul>
    );
}
