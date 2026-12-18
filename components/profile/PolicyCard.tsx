'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations, useTimeZone } from 'next-intl';
import { toast } from 'sonner';
import { proposePolicy, type PolicyState } from '@/lib/actions/policy.actions';
import { DEFAULT_POLICY, FULL_WEIGHT, MAX_COOLING_DAYS, MAX_ETFS, MAX_SINGLE_STOCK_LIMIT, MIN_SINGLE_STOCK_LIMIT, basketOf, basketOnly, isLegacyPlaceholder, samePolicy, type PolicySettings } from '@/lib/policy';
import { cn } from '@/lib/utils';
import EtfPreCheckCard from '@/components/etf/EtfPreCheckCard';
import { checkPolicyEtf } from '@/lib/background/client';
import { whenFormat } from '@/lib/display-time';

// Investment policy (T11): the plan's settings as numbered versions. A change needs a reason and takes effect after
// the cooling-off period of the version in force; the old rules apply until then. The ETF basket is the list of
// target ETFs (R7): one ETF needs no weights; several need weights that add up to 100%.
export default function PolicyCard({ state }: { state: PolicyState }) {
    const t = useTranslations('PolicyCard');
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const router = useRouter();
    const base = state.versions.at(-1)?.settings ?? DEFAULT_POLICY;
    const [draft, setDraft] = useState<PolicySettings>(base);
    const [reason, setReason] = useState('');
    const [pending, start] = useTransition();
    const when = (iso: string) => new Date(iso).toLocaleString(locale, whenFormat(timeZone));
    const describe = (s: PolicySettings) => `${t('summary', { symbol: s.symbol, orderType: t(`orderTypes.${s.orderType}`), shares: t(`shareModes.${s.shares}`), days: s.coolingDays })} · ${t('summaryMore', {
        limit: +(s.singleStockLimit * 100).toFixed(2),
        targets: s.etfTargets.map((x) => `${x.symbol} ${+(x.weight / 100).toFixed(2)}%`).join(' / '),
    })}`;
    const basket = basketOf(draft);
    const single = basket.length === 1;
    const setWeight = (symbol: string, pct: string) => {
        const bps = Math.max(0, Math.min(FULL_WEIGHT, Math.round((Number(pct) || 0) * 100)));
        setDraft({ ...draft, etfTargets: draft.etfTargets.map((x) => (x.symbol === symbol ? { symbol, weight: bps } : x)) });
    };
    const removeEtf = (symbol: string) => {
        const rest = draft.etfTargets.filter((x) => x.symbol !== symbol);
        if (!rest.length) return;
        const etfTargets = rest.length === 1 ? [{ symbol: rest[0].symbol, weight: FULL_WEIGHT }] : rest;
        setDraft({ ...draft, etfTargets, symbol: draft.symbol === symbol ? rest[0].symbol : draft.symbol });
    };
    // A new ETF is checked on the server (US exchange-traded product, daily bars on Tiingo) before it joins the list
    const [adding, setAdding] = useState('');
    const [checking, startCheck] = useTransition();
    const addEtf = () => {
        const symbol = adding.trim().toUpperCase();
        if (!symbol || basket.includes(symbol) || basket.length >= MAX_ETFS) return;
        startCheck(async () => {
            const res = await checkPolicyEtf(symbol).catch(() => null);
            if (!res) return void toast.error(t('errors.failed'));
            if (!res.ok) return void toast.error(t(`errors.${res.error}`, { symbol: res.symbol }));
            setDraft((d) => ({ ...d, etfTargets: [...d.etfTargets, { symbol: res.symbol, weight: 0 }] }));
            setAdding('');
        });
    };
    // R57: ETFs no saved version has had yet get the pre-add check under the list, before saving (facts only, never blocks)
    const known = new Set(state.versions.flatMap((v) => basketOf(v.settings)));
    const added = basket.filter((s) => !known.has(s) && !(state.versions.length === 0 && basketOf(DEFAULT_POLICY).includes(s)));
    const weightSum = draft.etfTargets.reduce((sum, x) => sum + x.weight, 0);
    // A version saved before R7 may hold the old five-ETF placeholder; it is kept as saved, with a one-time hint
    const legacy = isLegacyPlaceholder(base.etfTargets) && isLegacyPlaceholder(draft.etfTargets);
    // R14: replacing the placeholder in force takes effect at once (proposePolicy decides; this only says so)
    const currentLegacy = !!state.current && isLegacyPlaceholder(state.current.settings.etfTargets);
    const replacing = currentLegacy && !isLegacyPlaceholder(draft.etfTargets);
    // R25: only a basket-only save skips the cooling-off period; with other rules changed too, the whole version waits
    const replacingAlone = replacing && !!state.current && basketOnly(state.current.settings, draft);

    // What would be saved; R22: the reason box and the save button appear only once it differs from the latest version
    const proposed = basket.includes(draft.symbol) ? draft : { ...draft, symbol: basket[0] };
    const changed = !samePolicy(base, proposed);

    const submit = (e: FormEvent) => {
        e.preventDefault();
        if (!changed) return;
        start(async () => {
            const settings = proposed;
            const res = await proposePolicy(settings, reason).catch(() => null);
            if (!res) return void toast.error(t('errors.failed'));
            if (!res.ok) return void toast.error('symbol' in res ? t(`errors.${res.error}`, { symbol: res.symbol }) : t(`errors.${res.error}`));
            toast.success(Date.parse(res.version.effectiveAt) <= Date.now() ? t('savedNow', { version: res.version.version }) : t('savedLater', { version: res.version.version, date: when(res.version.effectiveAt) }));
            setReason('');
            router.refresh();
        });
    };

    const pick = <K extends keyof PolicySettings>(key: K, value: PolicySettings[K], label: string) => (
        <button key={String(value)} type="button" className={cn('btn btn-ghost h-8', draft[key] === value && 'is-on')} onClick={() => setDraft({ ...draft, [key]: value })}>{label}</button>
    );

    return (
        <div className="flex flex-col gap-3 p-4 text-[13px]">
            <div className="flex flex-col gap-1">
                <p>{state.current ? t('current', { version: state.current.version, summary: describe(state.current.settings) }) : t('none', { summary: describe(DEFAULT_POLICY) })}</p>
                {state.pending.map((p) => (
                    <p key={p.version} className="text-down">{t('pending', { version: p.version, date: when(p.effectiveAt), summary: describe(p.settings) })}</p>
                ))}
            </div>
            <form onSubmit={submit} className="flex flex-col gap-3 border-t border-line pt-3">
                {legacy && (
                    <p className="flex flex-wrap items-center gap-2 rounded-md bg-brand-soft px-3 py-2 text-brand-ink">
                        {t('legacyHint')}
                        <button type="button" className="btn btn-ghost h-7" onClick={() => setDraft({ ...draft, symbol: DEFAULT_POLICY.symbol, etfTargets: DEFAULT_POLICY.etfTargets.map((x) => ({ ...x })) })}>{t('legacyApply')}</button>
                    </p>
                )}
                <div className="flex flex-wrap items-center gap-1.5">
                    <span className="w-28 text-faint">{t('etfTargets')}</span>
                    {draft.etfTargets.map((x) => (
                        <span key={x.symbol} className="flex items-center gap-1 rounded-md border border-line px-1.5 py-0.5">
                            <span className="mono">{x.symbol}</span>
                            {!single && (
                                <input type="number" min={0} max={100} step={0.01} aria-label={t('weightOf', { symbol: x.symbol })}
                                    className="num h-7 w-20 rounded-md border border-input bg-transparent px-2"
                                    value={+(x.weight / 100).toFixed(2)} onChange={(e) => setWeight(x.symbol, e.target.value)} />
                            )}
                            {!single && <span className="text-faint">%</span>}
                            {!single && (
                                <button type="button" className="btn btn-ghost h-7 px-1.5" aria-label={t('removeEtf', { symbol: x.symbol })} title={t('removeEtf', { symbol: x.symbol })} onClick={() => removeEtf(x.symbol)}>×</button>
                            )}
                        </span>
                    ))}
                    {!single && <span className={cn('num', weightSum === FULL_WEIGHT ? 'text-faint' : 'text-down')}>{t('weightSum', { sum: +(weightSum / 100).toFixed(2) })}</span>}
                </div>
                {basket.length < MAX_ETFS && (
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="w-28 text-faint">{t('addEtf')}</span>
                        <input className="mono h-8 w-24 rounded-md border border-input bg-transparent px-2 uppercase" maxLength={10} placeholder={t('addEtfPlaceholder')}
                            value={adding} onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addEtf(); } }} />
                        <button type="button" className="btn btn-ghost h-8" disabled={checking || !adding.trim()} onClick={addEtf}>{checking ? t('checkingEtf') : t('addEtfButton')}</button>
                    </div>
                )}
                {added.length > 0 && (
                    <div className="flex flex-col gap-2" data-policy-precheck>
                        {added.map((s) => <EtfPreCheckCard key={s} symbol={s} />)}
                    </div>
                )}
                {!single && <div className="flex flex-wrap items-center gap-1.5"><span className="w-28 text-faint">{t('symbol')}</span>{basket.map((s) => pick('symbol', s, s))}</div>}
                <div className="flex flex-wrap items-center gap-1.5"><span className="w-28 text-faint">{t('orderType')}</span>{pick('orderType', 'single', t('orderTypes.single'))}{pick('orderType', 'ladder', t('orderTypes.ladder'))}</div>
                <div className="flex flex-wrap items-center gap-1.5"><span className="w-28 text-faint">{t('shares')}</span>{pick('shares', 'whole', t('shareModes.whole'))}{pick('shares', 'frac', t('shareModes.frac'))}</div>
                <label className="flex flex-wrap items-center gap-1.5">
                    <span className="w-28 text-faint">{t('coolingDays')}</span>
                    <input type="number" min={0} max={MAX_COOLING_DAYS} step={1} className="num h-8 w-20 rounded-md border border-input bg-transparent px-2"
                        value={draft.coolingDays} onChange={(e) => setDraft({ ...draft, coolingDays: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
                </label>
                <label className="flex flex-wrap items-center gap-1.5">
                    <span className="w-28 text-faint">{t('singleStockLimit')}</span>
                    <input type="number" min={MIN_SINGLE_STOCK_LIMIT * 100} max={MAX_SINGLE_STOCK_LIMIT * 100} step={0.5} className="num h-8 w-20 rounded-md border border-input bg-transparent px-2"
                        value={+(draft.singleStockLimit * 100).toFixed(2)} onChange={(e) => setDraft({ ...draft, singleStockLimit: (Number(e.target.value) || 0) / 100 })} />
                    <span className="text-faint">%</span>
                </label>
                {changed && (<>
                    <label className="flex flex-col gap-1">
                        <span className="text-faint">{t('reason')}</span>
                        <textarea required minLength={3} maxLength={1000} rows={2} className="rounded-md border border-input bg-transparent px-3 py-2" value={reason} onChange={(e) => setReason(e.target.value)} />
                    </label>
                    <p className="text-[12px] text-faint">{replacingAlone ? t('legacyNow') : replacing ? t('legacyMixed') : state.versions.length ? t('coolingNote', { days: state.current?.settings.coolingDays ?? DEFAULT_POLICY.coolingDays }) : t('firstNote')}</p>
                    <button type="submit" className="btn btn-primary self-start" disabled={pending || reason.trim().length < 3 || weightSum !== FULL_WEIGHT}>{t('save')}</button>
                </>)}
            </form>
        </div>
    );
}
