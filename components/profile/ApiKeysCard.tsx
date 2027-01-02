'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTimeZone, useTranslations } from 'next-intl';
import { whenFormat } from '@/lib/display-time';
import { toast } from '@/lib/toast';
import type { MarketDataStatus } from '@/lib/market/data-status';
import { ChevronDown, Coins, LineChart, Loader2, RefreshCw, TriangleAlert, Waypoints } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { deleteApiKey, saveApiKey, setTiingoPlan, testApiKey, type ApiKeyActionError, type ApiKeyProviderStatus, type ApiKeyStatus, type TiingoConnectionCheck } from '@/lib/actions/api-keys.actions';
import { TIINGO_PLANS, tiingoLimits, type TiingoPlan } from '@/lib/tiingo-plan';
import type { PullProvider, PullResult, PullStatus } from '@/lib/actions/pull.actions';
import { checkTiingoConnection, pullNow } from '@/lib/background/client';

const PROVIDERS = {
    tiingo: { name: 'Tiingo', purposeKey: 'purposeTiingo', icon: Waypoints },
    alphavantage: { name: 'Alpha Vantage', purposeKey: 'purposeAlphavantage', icon: Coins },
    finnhub: { name: 'Finnhub', purposeKey: 'purposeFinnhub', icon: LineChart },
} as const;

type Mode = { provider: ApiKeyProviderStatus['provider']; action: 'save' | 'remove' } | null;

export default function ApiKeysCard({ status, pull, market }: { status: ApiKeyStatus; pull?: PullStatus; market?: MarketDataStatus }) {
    const ui = useTranslations('ProfileUI');
    const [settings, setSettings] = useState<PullProvider | null>(null);
    const t = useTranslations('ApiKeysCard');
    const timeZone = useTimeZone() ?? 'UTC';
    const locale = useLocale();
    const when = (iso: string) => new Date(iso).toLocaleString(locale, whenFormat(timeZone));
    const tb = useTranslations('BrokerConnectionCard');
    // R61: the last manual pull per source, shown under its row
    const [pulled, setPulled] = useState<Partial<Record<PullProvider, PullResult & { ok: true }>>>({});
    const [pulling, setPulling] = useState<PullProvider | null>(null);
    const [avUsed, setAvUsed] = useState(pull?.alphaVantageUsedToday ?? 0);
    const avCap = pull?.alphaVantageCap ?? 25;
    useEffect(() => { if (pull) setAvUsed(pull.alphaVantageUsedToday); }, [pull]);
    const router = useRouter();
    const [mode, setMode] = useState<Mode>(null);
    const [apiKey, setApiKey] = useState('');
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState<string | null>(null);
    // Unknown until mounted: the server can't tell whether the browser reached it over HTTPS
    const [insecure, setInsecure] = useState(false);
    const [tiingoCheck, setTiingoCheck] = useState<TiingoConnectionCheck | null>(null);

    useEffect(() => {
        setInsecure(!window.isSecureContext);
    }, []);

    const close = () => {
        setMode(null);
        setApiKey('');
        setPassword('');
    };

    const errorText = (error: ApiKeyActionError, provider: string, status?: number) => {
        switch (error) {
            case 'wrong-password': return t('wrongPassword');
            case 'rate-limited': return t('tooManyTries');
            case 'rejected': return t('rejected', { provider, status: status ?? 0 });
            case 'bad-format': return t('badFormat');
            case 'no-master-key': return t('noMasterKey');
            case 'no-key': return t('noKeyToTest');
            default: return t('failed');
        }
    };

    const onSubmit = async (event: FormEvent) => {
        event.preventDefault();
        if (!mode) return;
        const { name } = PROVIDERS[mode.provider];
        setBusy(mode.provider);
        try {
            if (mode.action === 'save') {
                const result = await saveApiKey({ provider: mode.provider, apiKey, currentPassword: password });
                // Cleared whatever happened: the key is never kept or shown again in the page
                setApiKey('');
                setPassword('');
                if (!result.ok) {
                    toast.error(errorText(result.error, name, result.status));
                    return;
                }
                if (result.checked) toast.success(t('saved'));
                else toast.warning(t('savedUnchecked', { provider: name }));
            } else {
                const result = await deleteApiKey({ provider: mode.provider, currentPassword: password });
                setPassword('');
                if (!result.ok) {
                    toast.error(errorText(result.error, name));
                    return;
                }
                toast.success(t('removed'));
            }
            close();
            router.refresh();
        } catch {
            toast.error(t('failed'));
        } finally {
            setBusy(null);
        }
    };

    const onTest = async (provider: ApiKeyProviderStatus['provider']) => {
        const { name } = PROVIDERS[provider];
        setBusy(provider);
        try {
            const result = await testApiKey(provider);
            if (!result.ok) toast.error(errorText(result.error, name));
            else if (result.result === 'ok') toast.success(t('works'));
            else if (result.result === 'invalid') toast.error(t('rejected', { provider: name, status: result.status ?? 0 }));
            else if (result.result === 'quota') toast.error(t('quota', { provider: name, status: result.status ?? 0 }));
            else toast.error(t('unreachable', { provider: name }));
        } catch {
            toast.error(t('failed'));
        } finally {
            setBusy(null);
        }
    };

    // Tiingo (R13): REST, WebSocket and requests used, with the key the app uses; takes up to 30 seconds
    const onCheckTiingo = async () => {
        setBusy('tiingo');
        setTiingoCheck(null);
        try {
            const result = await checkTiingoConnection();
            if (!result.ok) toast.error(errorText(result.error, 'Tiingo'));
            else setTiingoCheck(result.check);
        } catch {
            toast.error(t('failed'));
        } finally {
            setBusy(null);
        }
    };

    // Starter / Power for the saved Tiingo key; the limits below follow it at once
    const onPlan = async (plan: TiingoPlan) => {
        setBusy('tiingo');
        try {
            const result = await setTiingoPlan(plan);
            if (!result.ok) toast.error(result.error === 'no-key' ? t('planNeedsKey') : errorText(result.error, 'Tiingo'));
            else {
                toast.success(t('planSaved', { plan: t(`plan_${plan}`) }));
                router.refresh();
            }
        } catch {
            toast.error(t('failed'));
        } finally {
            setBusy(null);
        }
    };

    const onPull = async (provider: PullProvider) => {
        setPulling(provider);
        try {
            const result = await pullNow(provider);
            if (!result.ok) {
                toast.error(result.error === 'rate-limited' ? t('pullWait') : result.error === 'no-key' ? t('noKeyToTest') : result.error === 'quota' ? t('pullQuota', { cap: avCap }) : result.error === 'owner-only' ? t('pullOwnerOnly') : t('failed'));
                return;
            }
            setPulled((p) => ({ ...p, [provider]: result }));
            if (result.provider === 'alphavantage') setAvUsed(result.usedToday);
            router.refresh();
        } catch {
            toast.error(t('failed'));
        } finally {
            setPulling(null);
        }
    };

    const pullLine = (r: PullResult & { ok: true }) => {
        const when = new Date(r.at).toLocaleString(locale, whenFormat(timeZone));
        let what = '';
        if (r.provider === 'tiingo') {
            what = t('pullTiingo', { updated: r.updated, added: r.added, failed: r.failed, remaining: r.remaining, requests: r.requests });
            if (r.reasons.length) what += ` · ${r.reasons.map((x) => tb(`barReasons.${x}`)).join('、')}`;
        } else if (r.provider === 'alphavantage') what = t('pullAlphaVantage', { requested: r.requested, refreshed: r.refreshed, failed: r.failed });
        else what = t('pullFinnhub', { refreshed: r.refreshed, symbols: r.symbols });
        return <p className="mt-2 text-[12px] text-faint num" data-testid={`pull-result-${r.provider}`} aria-live="polite">{t('pullLast', { time: when })} · {what}</p>;
    };

    const planRow = (row: ApiKeyProviderStatus) => {
        const plan = row.plan ?? 'starter';
        const editable = row.planSource === 'user';
        const limits = tiingoLimits(plan);
        return (
            <div className="mt-2.5 space-y-1.5" data-testid="tiingo-plan">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12.5px] text-faint" id="tiingo-plan-label">{t('planLabel')}</span>
                    <div role="radiogroup" aria-labelledby="tiingo-plan-label" className="flex gap-1">
                        {TIINGO_PLANS.map((p) => (
                            <button
                                key={p}
                                type="button"
                                role="radio"
                                aria-checked={plan === p}
                                className={`btn h-7 px-2.5 text-[12.5px] ${plan === p ? 'btn-primary' : 'btn-ghost'}`}
                                disabled={!editable || busy === 'tiingo' || plan === p}
                                onClick={() => onPlan(p)}
                            >
                                {t(`plan_${p}`)}
                            </button>
                        ))}
                    </div>
                </div>
                <p className="text-[12px] text-faint num">
                    {t('planLimits', { hourly: limits.hourly, daily: limits.daily, stored: limits.maxStored })}
                    {row.planSource === 'server' && <> · {t('planFromEnv')}</>}
                    {!row.planSource && <> · {t('planNoKey')}</>}
                </p>
            </div>
        );
    };

    const statusPill = (row: ApiKeyProviderStatus) => {
        if (row.source === 'user') {
            return <span className="pill is-up">{row.last4 ? t('statusSaved', { last4: row.last4 }) : t('statusSavedShort')}</span>;
        }
        if (row.source === 'user-unreadable') return <span className="pill is-down">{t('statusUnreadable')}</span>;
        if (row.source === 'server') return <span className="pill">{t('statusServer')}</span>;
        return <span className="pill">{t('statusNone')}</span>;
    };

    return (
        <div>
            {!!market?.bars.counts.problems && (
                <div className="profile-row m-4 mb-0 justify-between rounded-lg bg-warn/10 p-3 text-warn">
                    <b>{ui('issues', { count: market.bars.counts.problems })}</b>
                    <button className="profile-link" onClick={() => {
                        const button = document.querySelector<HTMLButtonElement>('#daily-bars [data-filter="problems"]');
                        button?.click();
                        document.getElementById('daily-bars')?.scrollIntoView({ block: 'start' });
                    }}>{ui('viewIssues')}</button>
                </div>
            )}
            {insecure && (
                <p role="alert" className="flex items-start gap-2 border-b border-line px-3.5 py-3 text-[13px] text-warn">
                    <TriangleAlert className="mt-0.5 size-4 flex-none" />
                    {t('insecureWarning')}
                </p>
            )}
            {!status.canSave && (
                <p className="border-b border-line px-3.5 py-3 text-[13px] text-faint">
                    {status.cannotSaveReason === 'no-password' ? t('needsPassword') : t('noMasterKey')}
                </p>
            )}
            <ul className="row-list">
                {status.providers.map((row) => {
                    const { name, purposeKey, icon: Icon } = PROVIDERS[row.provider];
                    const saved = row.source === 'user' || row.source === 'user-unreadable';
                    const open = mode?.provider === row.provider;
                    const isBusy = busy === row.provider;
                    const h = market?.health[row.provider];
                    const down = h?.lastFailureAt && (!h.lastSuccessAt || h.lastFailureAt > h.lastSuccessAt);
                    const usage = market?.tiingoUsage;
                    return (
                        <li key={row.provider} className="p-4" data-source={name}>
                            <div className="profile-provider">
                                <div>
                                    <div className="profile-row">
                                        <Icon className="size-4 text-faint" />
                                        <b>{name}</b>
                                        {h && row.source !== 'none' && <span className={`pill ${down ? 'is-down' : h.lastSuccessAt ? 'is-up' : ''}`}>
                                            {tb(down ? 'healthDown' : h.lastSuccessAt ? 'healthOk' : 'healthNever')}
                                        </span>}
                                        {statusPill(row)}
                                    </div>
                                    <p className="mt-1 text-xs text-faint">{t(purposeKey)}</p>
                                </div>
                                <div className="grid gap-1 text-xs text-faint">
                                    {row.provider === 'tiingo' && usage && <span>{usage.plan === 'power' ? 'Power' : 'Starter'} · {tb('tiingoUsage', { hour: usage.hour, hourly: usage.hourlyBudget, day: usage.day, daily: usage.dailyBudget })}</span>}
                                    {row.provider === 'alphavantage' && <span data-testid="av-used">{t('pullAvUsed', { used: avUsed, cap: avCap })}</span>}
                                    {h && <span className={down ? 'text-warn' : ''}>
                                        {down ? tb('lastFailure', { time: when(h.lastFailureAt!), error: h.lastError ?? '' })
                                            : h.lastSuccessAt ? tb('lastSuccess', { time: when(h.lastSuccessAt) }) : tb('noSuccessYet')}
                                    </span>}
                                </div>
                                <div className="profile-row">
                                    <button type="button" className={`btn h-8 ${row.provider === 'tiingo' && market?.bars.counts.problems ? 'btn-primary' : 'btn-ghost'}`}
                                        data-testid={`pull-${row.provider}`}
                                        disabled={row.source === 'none' || pulling !== null || (row.provider === 'alphavantage' && avUsed >= avCap)}
                                        onClick={() => onPull(row.provider)}>
                                        {pulling === row.provider ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                                        {t('pullNow')}
                                    </button>
                                    <button className="profile-link" aria-expanded={settings === row.provider}
                                        aria-controls={`settings-${row.provider}`}
                                        onClick={() => { close(); setSettings(settings === row.provider ? null : row.provider); }}>
                                        {ui('settings')}<ChevronDown className={settings === row.provider ? 'rotate-180' : ''} />
                                    </button>
                                </div>
                            </div>
                            {pulled[row.provider] && pullLine(pulled[row.provider]!)}
                            <div id={`settings-${row.provider}`} hidden={settings !== row.provider}>
                            <div className="mt-2.5 flex flex-wrap gap-2">
                                <button
                                    type="button"
                                    className="btn btn-ghost h-8"
                                    disabled={!status.canSave || isBusy}
                                    onClick={() => { close(); setMode({ provider: row.provider, action: 'save' }); }}
                                >
                                    {saved ? t('replace') : t('add')}
                                </button>
                                <button
                                    type="button"
                                    className="btn btn-ghost h-8"
                                    disabled={row.source === 'none' || isBusy}
                                    onClick={() => (row.provider === 'tiingo' ? onCheckTiingo() : onTest(row.provider))}
                                >
                                    {row.provider === 'tiingo' ? (isBusy && !mode ? t('checking') : t('testConnection')) : t('test')}
                                </button>
                                {saved && (
                                    <button
                                        type="button"
                                        className="btn btn-ghost h-8"
                                        disabled={isBusy}
                                        onClick={() => { close(); setMode({ provider: row.provider, action: 'remove' }); }}
                                    >
                                        {t('remove')}
                                    </button>
                                )}
                            </div>
                            {row.provider === 'tiingo' && planRow(row)}
                            {row.provider === 'tiingo' && tiingoCheck && (
                                <ul className="mt-2.5 space-y-1 text-[12px] num" aria-live="polite">
                                    <li className={tiingoCheck.rest.status === 'pass' ? 'text-up' : 'text-down'}>
                                        {tiingoCheck.rest.status === 'pass' ? 'PASS' : 'FAIL'} · {t('checkRest')} — {tiingoCheck.rest.detail}
                                    </li>
                                    <li className={tiingoCheck.websocket.status === 'pass' ? 'text-up' : 'text-down'}>
                                        {tiingoCheck.websocket.status === 'pass' ? 'PASS' : 'FAIL'} · {t('checkStream')} — {tiingoCheck.websocket.code === 'closed'
                                            ? t('checkStreamClosed')
                                            : tiingoCheck.websocket.detail}
                                    </li>
                                    <li className="text-faint">INFO · {t('checkRequests', { count: tiingoCheck.requests })} · {tiingoCheck.source === 'user' ? t('checkKeyUser') : t('checkKeyServer')}</li>
                                </ul>
                            )}
                            {open && (
                                <form onSubmit={onSubmit} className="mt-3 flex flex-col gap-3">
                                    {mode.action === 'save' && (
                                        <div className="space-y-2">
                                            <Label htmlFor={`api-key-${row.provider}`} className="form-label">{t('keyLabel')}</Label>
                                            <Input
                                                id={`api-key-${row.provider}`}
                                                className="form-input"
                                                type="password"
                                                autoComplete="off"
                                                spellCheck={false}
                                                value={apiKey}
                                                onChange={(event) => setApiKey(event.target.value)}
                                                required
                                            />
                                        </div>
                                    )}
                                    <div className="space-y-2">
                                        <Label htmlFor={`api-key-password-${row.provider}`} className="form-label">{t('passwordLabel')}</Label>
                                        <Input
                                            id={`api-key-password-${row.provider}`}
                                            className="form-input"
                                            type="password"
                                            autoComplete="current-password"
                                            value={password}
                                            onChange={(event) => setPassword(event.target.value)}
                                            required
                                        />
                                    </div>
                                    <div className="flex gap-2">
                                        <button type="submit" className="btn btn-primary" disabled={isBusy}>
                                            {mode.action === 'save' ? t('save') : t('remove')}
                                        </button>
                                        <button type="button" className="btn btn-ghost" onClick={close} disabled={isBusy}>
                                            {t('cancel')}
                                        </button>
                                    </div>
                                </form>
                            )}
                            </div>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
