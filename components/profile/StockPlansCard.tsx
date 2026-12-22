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
            {panels.length > 0 && (
                <div className="overflow-x-auto">
                    <table className="data-table text-[12.5px] [&_td]:h-10 [&_th]:h-8">
                        <thead>
                            <tr>
                                <th>{t('cols.symbol')}</th>
                                <th className="is-num">{t('cols.budget')}</th>
                                <th className="is-num">{t('cols.buys')}</th>
                                <th>{t('cols.reason')}</th>
                                <th>{t('cols.cooling')}</th>
                                <th />
                            </tr>
                        </thead>
                        <tbody>
                            {panels.map((p) => {
                                const bought = boughtCount(p.status);
                                const reason = p.reasons.at(-1);
                                return (
                                    <tr key={p.symbol} data-symbol={p.symbol}>
                                        <td className="font-semibold">{p.symbol}</td>
                                        <td className="is-num">{p.plan ? usd(p.plan.lossBudgetCents) : '—'}</td>
                                        <td className="is-num">{p.plan ? `${bought ?? 0}/${p.plan.totalBuys}` : '—'}</td>
                                        <td>{reason ? `v${reason.version}` : <span className="text-down">{t('reasonMissing')}</span>}</td>
                                        <td className="text-faint">{p.pending.length ? t('coolingUntil', { version: p.pending[0].version, date: when(p.pending[0].effectiveAt) }) : '—'}</td>
                                        <td className="text-right">
                                            <button type="button" className="btn btn-ghost h-7 px-2 text-[12px]" aria-expanded={open === p.symbol} onClick={() => setOpen(open === p.symbol ? null : p.symbol)}>
                                                {open === p.symbol ? <><X />{t('close')}</> : <><Pencil />{t('edit')}</>}
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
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
                className="flex flex-wrap items-center gap-1.5 border-t border-border p-4"
                onSubmit={(e) => { e.preventDefault(); if (SYMBOL.test(add)) { setOpen(add); setAdding(''); } }}
            >
                <input className="h-8 w-36 rounded-md border border-input bg-transparent px-2 uppercase" value={adding} onChange={(e) => setAdding(e.target.value)} placeholder={t('addPlaceholder')} aria-label={t('add')} maxLength={10} />
                <button type="submit" className="btn btn-ghost h-8" disabled={!SYMBOL.test(add)}><Plus />{t('add')}</button>
                <span className="text-[12px] text-faint">{tp('coolingNote')}</span>
            </form>
        </div>
    );
}
