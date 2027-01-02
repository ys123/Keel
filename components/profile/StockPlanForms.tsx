'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations, useTimeZone } from 'next-intl';
import { toast } from '@/lib/toast';
import { proposeStockPlan, saveReasonCard, type StockPanel } from '@/lib/actions/stock-plan.actions';
import { DEFAULT_CHECKLIST_KEYS, DEFAULT_TOTAL_BUYS, MAX_TOTAL_BUYS, MIN_TOTAL_BUYS, mentionsPrice, weekStart } from '@/lib/stock-plan';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { cn } from '@/lib/utils';
import InfoTip, { TipText } from '@/components/ui/info-tip';
import { whenFormat } from '@/lib/display-time';

const usd = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const input = 'h-8 rounded-md border border-input bg-transparent px-2';

/** What the two forms need: the stock, its plan in force and cooling off, its reason card versions. */
export type StockPlanTarget = Pick<StockPanel, 'symbol' | 'plan' | 'pending' | 'reasons'>;

// R26, moved to Profile by R66: the stock plan (loss budget, number of buys, start week) is part of the investment
// policy: a change is a new policy version with a reason and waits out the cooling-off period. The reason card (why,
// three conditions that would end the reason, the review checklist) is versioned on its own and is needed before the
// first order. Nothing here says whether to buy or sell.
export function PlanForm({ panel }: { panel: StockPlanTarget }) {
    const t = useTranslations('StockPlan');
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const router = useRouter();
    const plan = panel.plan;
    const [budget, setBudget] = useState(plan ? String(plan.lossBudgetCents / 100) : '');
    const [buys, setBuys] = useState(plan?.totalBuys ?? DEFAULT_TOTAL_BUYS);
    const [start, setStart] = useState(plan?.startWeek ?? weekStart(nowInNewYork().date));
    const [reason, setReason] = useState('');
    const [pending, startSave] = useTransition();
    const when = (iso: string) => new Date(iso).toLocaleString(locale, whenFormat(timeZone));
    const cents = Math.round(Number(budget) * 100);
    const changed = !plan || cents !== plan.lossBudgetCents || buys !== plan.totalBuys || weekStart(start) !== plan.startWeek;

    const submit = (e: FormEvent) => {
        e.preventDefault();
        startSave(async () => {
            const res = await proposeStockPlan(panel.symbol, { lossBudget: budget, totalBuys: buys, startWeek: start }, reason).catch(() => null);
            if (!res) return void toast.error(t('errors.failed'));
            if (!res.ok) return void toast.error(t(`errors.${res.error}`));
            toast.success(Date.parse(res.effectiveAt) <= Date.now() ? t('savedNow') : t('savedLater', { date: when(res.effectiveAt) }));
            setReason('');
            router.refresh();
        });
    };

    return (
        <form onSubmit={submit} className="flex flex-col gap-2.5">
            <h3 className="font-semibold">{t('planTitle')}</h3>
            <p className="text-faint">
                {plan ? t('planInForce', { budget: usd(plan.lossBudgetCents), cap: usd(plan.lossBudgetCents * 2), buys: plan.totalBuys, start: plan.startWeek }) : t('planNone')}
            </p>
            {panel.pending.map((p) => (
                <p key={p.version} className="text-down">{p.plan ? t('planPending', { version: p.version, date: when(p.effectiveAt), budget: usd(p.plan.lossBudgetCents), buys: p.plan.totalBuys }) : t('planPendingRemove', { version: p.version, date: when(p.effectiveAt) })}</p>
            ))}
            <label className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex w-40 items-start gap-0.5 text-faint">{t('lossBudget')}<InfoTip label={t('lossBudget')} className="-mt-1 size-4"><TipText>{t('lossBudgetHelp')}</TipText></InfoTip></span>
                <span className="text-faint">$</span>
                <input className={cn(input, 'num w-28')} inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} required aria-describedby="loss-budget-help" aria-label={t('lossBudget')} />
            </label>
            {/* The figure stays on the page; the explanation is behind the (i) */}
            {cents > 0 && <p id="loss-budget-help" className="text-[12px] text-faint">{t('capIs', { cap: usd(cents * 2) })}</p>}
            <label className="flex flex-wrap items-center gap-1.5">
                <span className="w-40 text-faint">{t('totalBuys')}</span>
                <input type="number" className={cn(input, 'num w-20')} min={MIN_TOTAL_BUYS} max={MAX_TOTAL_BUYS} step={1} value={buys} onChange={(e) => setBuys(Math.floor(Number(e.target.value) || DEFAULT_TOTAL_BUYS))} />
                {cents > 0 && <span className="num text-faint">{t('perBuy', { amount: usd(Math.floor((cents * 2) / Math.max(1, buys))) })}</span>}
            </label>
            <label className="flex flex-wrap items-center gap-1.5">
                <span className="w-40 text-faint">{t('startWeek')}</span>
                <input type="date" className={input} value={start} onChange={(e) => setStart(e.target.value)} required />
            </label>
            {changed && (
                <>
                    <label className="flex flex-col gap-1">
                        <span className="text-faint">{t('changeReason')}</span>
                        <textarea required minLength={3} maxLength={1000} rows={2} className="rounded-md border border-input bg-transparent px-3 py-2" value={reason} onChange={(e) => setReason(e.target.value)} />
                    </label>
                    <p className="text-[12px] text-faint">{t('coolingNote')}</p>
                    <button type="submit" className="btn btn-primary self-start" disabled={pending || reason.trim().length < 3 || !(cents > 0)}>{t('savePlan')}</button>
                </>
            )}
        </form>
    );
}

export function ReasonForm({ panel }: { panel: StockPlanTarget }) {
    const t = useTranslations('StockPlan');
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const router = useRouter();
    const latest = panel.reasons.at(-1) ?? null;
    const [why, setWhy] = useState(latest?.why ?? '');
    const [inv, setInv] = useState<string[]>(latest?.invalidators ?? ['', '', '']);
    const [checklist, setChecklist] = useState<string>((latest?.checklist ?? DEFAULT_CHECKLIST_KEYS.map((k) => t(`checklist.${k}`))).join('\n'));
    const [pending, startSave] = useTransition();
    const day = (iso: string) => new Date(iso).toLocaleDateString(locale, { timeZone, year: 'numeric', month: 'short', day: 'numeric' });

    const submit = (e: FormEvent) => {
        e.preventDefault();
        startSave(async () => {
            const res = await saveReasonCard(panel.symbol, { why, invalidators: inv, checklist: checklist.split('\n') }).catch(() => null);
            if (!res) return void toast.error(t('errors.failed'));
            if (!res.ok) {
                const err = res.error;
                if (typeof err === 'object' && err.field === 'invalidators') return void toast.error(err.error === 'price' ? t('errors.price', { n: err.index + 1 }) : t('errors.invalidator', { n: err.index + 1 }));
                if (typeof err === 'object') return void toast.error(t(`errors.${err.field}`));
                return void toast.error(t(`errors.${err}`));
            }
            toast.success(t('reasonSaved', { version: res.version }));
            router.refresh();
        });
    };

    return (
        <form onSubmit={submit} className="flex flex-col gap-2.5">
            <h3 className="font-semibold">{t('reasonTitle')}{latest ? ` · v${latest.version}` : ''}</h3>
            {!latest && <p className="text-faint">{t('reasonNone')}</p>}
            <label className="flex flex-col gap-1">
                <span className="text-faint">{t('why')}</span>
                <textarea required minLength={3} maxLength={1000} rows={2} className="rounded-md border border-input bg-transparent px-3 py-2" value={why} onChange={(e) => setWhy(e.target.value)} />
            </label>
            <fieldset className="flex flex-col gap-1.5">
                <legend className="inline-flex items-start gap-0.5 text-faint">{t('invalidators')}<InfoTip label={t('invalidators')} className="-mt-1 size-4"><TipText>{t('invalidatorsHelp')}</TipText></InfoTip></legend>
                {inv.map((v, i) => {
                    const pricey = mentionsPrice(v);
                    return (
                        <div key={i} className="flex flex-col gap-0.5">
                            <input className={cn(input, 'w-full', pricey && 'border-down')} maxLength={300} required value={v} aria-label={t('invalidatorN', { n: i + 1 })}
                                onChange={(e) => setInv(inv.map((x, j) => (j === i ? e.target.value : x)))} />
                            {pricey && <span className="text-[12px] text-down">{t('errors.price', { n: i + 1 })}</span>}
                        </div>
                    );
                })}
            </fieldset>
            <label className="flex flex-col gap-1">
                <span className="text-faint">{t('checklistLabel')}</span>
                <textarea rows={3} className="rounded-md border border-input bg-transparent px-3 py-2" value={checklist} onChange={(e) => setChecklist(e.target.value)} />
            </label>
            <button type="submit" className="btn btn-primary self-start" disabled={pending || inv.some(mentionsPrice)}>{latest ? t('saveNewVersion') : t('saveReason')}</button>
            {panel.reasons.length > 1 && (
                <details className="text-faint">
                    <summary className="cursor-pointer">{t('olderVersions', { count: panel.reasons.length - 1 })}</summary>
                    <ul className="mt-2 flex flex-col gap-2">
                        {[...panel.reasons].slice(0, -1).reverse().map((r) => (
                            <li key={r.version} className="flex flex-col gap-0.5">
                                <b>v{r.version} · {day(r.createdAt)}</b>
                                <span dir="auto">{r.why}</span>
                                <span dir="auto">{r.invalidators.map((x, i) => `${i + 1}. ${x}`).join('  ')}</span>
                            </li>
                        ))}
                    </ul>
                </details>
            )}
        </form>
    );
}
