'use client';

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ChartNoAxesColumn, Clock, Grid2X2, History, ListChecks, Pencil } from 'lucide-react';
import { formatCents } from '@/lib/ledger/money';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations, useTimeZone } from 'next-intl';
import { toast } from '@/lib/toast';
import { proposePolicy, type PolicyState } from '@/lib/actions/policy.actions';
import { DEFAULT_POLICY, FULL_WEIGHT, MAX_COOLING_DAYS, MAX_ETFS, MAX_SINGLE_STOCK_LIMIT, MIN_SINGLE_STOCK_LIMIT, basketOf, basketOnly, isLegacyPlaceholder, policyDiff, samePolicy, type PolicySettings } from '@/lib/policy';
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
        if (checking || !symbol || basket.includes(symbol) || basket.length >= MAX_ETFS) return;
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

    const canReview = changed && !checking && !pending && weightSum === FULL_WEIGHT && reason.trim().length >= 3;
    const submit = () => {
        if (!canReview) return;
        start(async () => {
            const settings = proposed;
            const res = await proposePolicy(settings, reason).catch(() => null);
            if (!res) return void toast.error(t('errors.failed'));
            if (!res.ok) return void toast.error('symbol' in res ? t(`errors.${res.error}`, { symbol: res.symbol }) : t(`errors.${res.error}`));
            toast.success(Date.parse(res.version.effectiveAt) <= Date.now() ? t('savedNow', { version: res.version.version }) : t('savedLater', { version: res.version.version, date: when(res.version.effectiveAt) }));
            setView(null);
            setReason('');
            router.refresh();
        });
    };

    const pick = <K extends keyof PolicySettings>(key: K, value: PolicySettings[K], label: string) => (
        <button key={String(value)} type="button" className={cn('btn btn-ghost h-8', draft[key] === value && 'is-on')} onClick={() => setDraft({ ...draft, [key]: value })}>{label}</button>
    );

    const active = state.current?.settings ?? DEFAULT_POLICY;
    const ui = useTranslations('ProfileUI');
    const perf = useTranslations('Performance');
    const [view, setView] = useState<'edit' | 'history' | 'review' | null>(null);
    const close = () => {
        if (pending || checking) return;
        setView(null);
        setDraft(base);
        setReason('');
        setAdding('');
    };
    const value = (field: string, v: string | number) => field === 'orderType'
        ? t(`orderTypes.${v as PolicySettings['orderType']}`) : field === 'shares' ? t(`shareModes.${v as PolicySettings['shares']}`)
            : field === 'singleStockLimit' ? `${+(Number(v) * 100).toFixed(2)}%` : v;
    const plan = (p: NonNullable<PolicySettings['stockPlans']>[number] | null) =>
        p ? `${formatCents(p.lossBudgetCents)} · ${p.totalBuys} · ${p.startWeek}` : '—';
    const differences = (prev: PolicySettings, next: PolicySettings) => (
        <dl className="grid gap-2 text-[13px]">
            {policyDiff(prev, next).map(c => <div className="grid gap-1" key={c.field}>
                <dt className="text-xs text-faint">{perf(`fields.${c.field}`)}</dt>
                <dd>{c.field === 'stockPlans'
                    ? c.changes.map(x => <p key={x.symbol}>{x.symbol}　{plan(x.from)} → {plan(x.to)}</p>)
                    : c.field === 'etfTargets'
                        ? c.changes.map(x => <p key={x.symbol}>{x.symbol}　{x.from / 100}% → {x.to / 100}%</p>)
                        : <>{value(c.field, c.from)} → <b className="text-brand-ink">{value(c.field, c.to)}</b></>}</dd>
            </div>)}
        </dl>
    );
    const cooling = replacingAlone ? t('legacyNow') : replacing ? t('legacyMixed')
        : state.versions.length ? t('coolingNote', { days: active.coolingDays }) : t('firstNote');
    const colors = ['var(--brand)', '#95b5ed', '#dfb787', '#c3a1e9', '#d59199', '#8bcbdc', '#c8ce77', '#a3c79e', '#e495be', '#abaeaf'];
    const graph = (settings: PolicySettings) => <div className="profile-weight-bar" aria-hidden>
        {settings.etfTargets.map((x, i) => x.weight > 0 &&
            <span key={x.symbol} style={{ flex: x.weight, backgroundColor: colors[i % colors.length] }} />)}
    </div>;
    return (
        <div className="grid gap-4 p-4 text-[13px]">
            {state.pending.map(p => <details key={p.version} className="profile-disclosure rounded-lg bg-warn/10 p-3">
                <summary className="text-warn">{ui('pending', { version: p.version, date: when(p.effectiveAt) })}</summary>
                <p className="mb-2 break-words">{p.reason}</p>
                {differences(active, p.settings)}
            </details>)}
            <div className="profile-row justify-between">
                <div className="profile-row"><b className="text-[15px]">{ui('allocation')}</b>
                    <span className="pill is-up">{state.current ? ui('current', { version: state.current.version }) : ui('default')}</span>
                </div>
                <div className="profile-row">
                    {state.versions.length > 0 && <button className="profile-link" onClick={() => setView('history')}>{ui('history')}<History /></button>}
                    <button type="button" className="btn btn-primary h-9" onClick={() => setView('edit')}><Pencil />{ui('editPolicy')}</button>
                </div>
            </div>
            <div className="grid gap-2">
                <div className="profile-row gap-x-6">
                    {active.etfTargets.map((x, i) => <div key={x.symbol} className="flex items-center gap-2">
                        <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: colors[i % colors.length] }} />
                        <span className="font-semibold text-foreground">{x.symbol}</span>
                        <b className="text-lg tabular-nums">{x.weight / 100}%</b>
                    </div>)}
                </div>
                {graph(active)}
            </div>
            <dl className="profile-metrics">
                <div><dt><ListChecks />{t('orderType')}</dt><dd>{t(`orderTypes.${active.orderType}`)}</dd></div>
                <div><dt><Grid2X2 />{ui('units')}</dt><dd>{t(`shareModes.${active.shares}`)}</dd></div>
                <div><dt><Clock />{ui('cooling')}</dt><dd>{ui('days', { count: active.coolingDays })}</dd></div>
                <div><dt><ChartNoAxesColumn />{t('singleStockLimit')}</dt><dd>{value('singleStockLimit', active.singleStockLimit)}</dd></div>
            </dl>
            <Dialog open={view !== null} onOpenChange={v => { if (!v) close(); }}>
                <DialogContent className="max-h-[90dvh] overflow-y-auto text-[13px]">
                    <DialogTitle>{ui(view === 'history' ? 'history' : view === 'review' ? 'review' : 'editPolicy')}</DialogTitle>
                    <DialogDescription>{view === 'history' ? ui('historyHint') : cooling}</DialogDescription>
                    {view === 'history' ? <div className="grid gap-4">
                        {state.versions.map((v, i) => <section className="grid gap-2 border-t border-border pt-3" key={v.version}>
                            <b>v{v.version} · {when(v.effectiveAt)}</b>
                            <p className="break-words text-faint">{v.reason}</p>
                            {i ? differences(state.versions[i - 1].settings, v.settings) : <p>{describe(v.settings)}</p>}
                        </section>).reverse()}
                    </div> : view === 'review' ? <div className="grid gap-3">
                        {differences(base, proposed)}
                        <p className="break-words rounded-lg bg-hover p-3">{reason}</p>
                        <div className="profile-row justify-end">
                            <button className="btn btn-ghost" disabled={pending} onClick={() => setView('edit')}>{ui('back')}</button>
                            <button className="btn btn-primary" disabled={pending} onClick={submit}>{t('save')}</button>
                        </div>
                    </div> : <form onSubmit={e => { e.preventDefault(); if (canReview) setView('review'); }} className="grid min-w-0 gap-3">
                            {state.pending.length > 0 && <p className="text-warn">{ui('editingPending', { version: state.versions.at(-1)!.version })}</p>}
                            {graph(draft)}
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
                                <button type="submit" className="btn btn-primary justify-self-end" disabled={!canReview}>{ui('review')}</button>
                            </>)}
                        </form>}
                </DialogContent>
            </Dialog>
        </div>
    );
}
