'use client';

import { useState } from 'react';
import { useLocale, useTimeZone, useTranslations } from 'next-intl';
import { Pencil, Plus, X } from 'lucide-react';
import type { StockPanel } from '@/lib/actions/stock-plan.actions';
import { PlanForm, ReasonForm, type StockPlanTarget } from '@/components/profile/StockPlanForms';
import { boughtCount } from '@/lib/stock-plan';

const usd = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;

// R66: Profile → plan → stock plans (#stock-plans), moved here from each stock's page. One row per stock (loss budget,
// buys, reason card version, cooling-off state), Edit opens the plan and reason-card forms under it; "Add stock plan"
// takes a symbol. proposeStockPlan / saveReasonCard keep their rules: a plan change is a new policy version that waits
// out the cooling-off period, a reason card gets a new version.
export default function StockPlansCard({ panels, open: initialOpen }: { panels: StockPanel[]; open?: string }) {
    const t = useTranslations('StockPlans');
    const ui = useTranslations('ProfileUI');
    const tp = useTranslations('StockPlan');
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const known = new Set(panels.map((p) => p.symbol));
    const [open, setOpen] = useState<string | null>(initialOpen && SYMBOL.test(initialOpen) ? initialOpen : null);
    const [adding, setAdding] = useState('');
    const when = (iso: string) => new Date(iso).toLocaleDateString(locale, { timeZone, month: 'short', day: 'numeric' });
    const blank = (symbol: string): StockPlanTarget => ({ symbol, plan: null, pending: [], reasons: [] });
    const target = open ? panels.find((p) => p.symbol === open) ?? blank(open) : null;
    const add = adding.trim().toUpperCase();

    return (
        <div className="flex flex-col text-[13px]" data-testid="stock-plans">
            {panels.length === 0 && !open && <p className="p-4 text-faint">{t('none')}</p>}
            {panels.map(p => {
                const bought = boughtCount(p.status) ?? 0;
                const reason = p.reasons.at(-1);
                return <div key={p.symbol} data-symbol={p.symbol} className="profile-stock-row">
                    <div>
                        <b className="text-[15px]">{p.symbol}</b>
                        <p className="text-xs text-faint">{t('cols.budget')} {p.plan ? usd(p.plan.lossBudgetCents) : '—'}</p>
                        {p.pending.length > 0 && <p className="text-xs text-warn">{t('coolingUntil', { version: p.pending[0].version, date: when(p.pending[0].effectiveAt) })}</p>}
                    </div>
                    <div className="profile-progress">
                        {p.plan && <>
                            <div className="profile-row justify-between text-xs">
                                <span>{tp('summaryBought', { n: bought, total: p.plan.totalBuys })}</span>
                                <span className="text-faint">{ui('remaining', { count: Math.max(0, p.plan.totalBuys - bought) })}</span>
                            </div>
                            <div className="mt-2 flex gap-1" aria-hidden>
                                {Array.from({ length: p.plan.totalBuys }, (_, i) => <span key={i} className={`h-1.5 flex-1 rounded-sm ${i < bought ? 'bg-brand' : 'bg-line'}`} />)}
                            </div>
                        </>}
                    </div>
                    <div className="profile-row justify-end">
                        <button className={reason ? 'profile-link' : 'text-warn'} onClick={() => setOpen(p.symbol)}>
                            {reason ? `${t('cols.reason')} v${reason.version}` : t('reasonMissing')}
                        </button>
                        <button type="button" className="btn btn-ghost h-8" aria-expanded={open === p.symbol} onClick={() => setOpen(open === p.symbol ? null : p.symbol)}>
                            {open === p.symbol ? <><X />{t('close')}</> : <><Pencil />{t('edit')}</>}
                        </button>
                    </div>
                </div>;
            })}
            {target && (
                <div className="border-t border-border" data-testid="stock-plan-editor" data-symbol={target.symbol}>
                    <p className="flex items-center justify-between px-4 pt-3 font-semibold">
                        {target.symbol}
                        {!known.has(target.symbol) && <button type="button" className="icon-btn" aria-label={t('close')} onClick={() => setOpen(null)}><X /></button>}
                    </p>
                    <div className="grid gap-4 p-4 lg:grid-cols-2">
                        <PlanForm key={`plan-${target.symbol}`} panel={target} />
                        <ReasonForm key={`reason-${target.symbol}`} panel={target} />
                    </div>
                </div>
            )}
            <form
                className="profile-row border-t border-border p-4"
                onSubmit={(e) => { e.preventDefault(); if (SYMBOL.test(add)) { setOpen(add); setAdding(''); } }}
            >
                <input className="h-8 w-36 rounded-md border border-input bg-transparent px-2 uppercase" value={adding} onChange={(e) => setAdding(e.target.value)} placeholder={t('addPlaceholder')} aria-label={t('add')} maxLength={10} />
                <button type="submit" className="btn btn-ghost h-8" disabled={!SYMBOL.test(add)}><Plus />{t('add')}</button>
                <span className="text-[12px] text-faint">{tp('coolingNote')}</span>
            </form>
        </div>
    );
}
