'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Archive, ArchiveRestore, Plus, Trash2 } from 'lucide-react';
import { archivePortfolio, createPortfolio, deletePortfolio, exportPortfolioCsv, updatePortfolio, type PortfolioRow } from '@/lib/actions/portfolio.actions';
import { NAME_MAX, PORTFOLIO_ROLES, PORTFOLIO_SOURCES, type PortfolioError, type PortfolioRole, type PortfolioSource } from '@/lib/portfolio-rules';
import { formatCents } from '@/lib/ledger/money';
import { cn } from '@/lib/utils';

const field = 'h-8 rounded-md border border-input bg-transparent px-2';
type Draft = { name: string; source: PortfolioSource; role: PortfolioRole };
const NEW = '__new__';

// R60: Profile → Portfolio (效果图 5). Left: the Portfolios in use (name, role · source, value, cash), "Add
// Portfolio", archived ones folded at the bottom. Right: the one picked: name, source, role and currency to edit, then
// read-only facts from the ledger: Cash Position, the broker statement's cash and whether it matched, the holdings.
// Archive and Delete at the bottom (delete with records asks for the name and downloads a CSV of them first).
export default function PortfolioCard({ portfolios, open }: { portfolios: PortfolioRow[]; open?: string }) {
    const t = useTranslations('Portfolio');
    const router = useRouter();
    const active = portfolios.filter((p) => !p.archivedAt);
    const archived = portfolios.filter((p) => p.archivedAt);
    const [sel, setSel] = useState<string>(portfolios.some((p) => p.id === open) ? open! : active[0]?.id ?? NEW);
    const current = portfolios.find((p) => p.id === sel) ?? null;
    const money = (c: number | null) => (c === null ? '—' : formatCents(c));
    const label = (p: { role: PortfolioRole; source: PortfolioSource }) => t('roleSource', { role: t(`roles.${p.role}`), source: t(`sources.${p.source}`) });

    const row = (p: PortfolioRow) => (
        <li key={p.id}>
            <button type="button" onClick={() => setSel(p.id)} aria-current={sel === p.id} data-portfolio-row={p.id}
                className={cn('flex w-full flex-col gap-0.5 px-3.5 py-2.5 text-left text-[13px] transition-colors hover:bg-hover', sel === p.id && 'bg-brand-soft')}>
                <b className="text-[14px]">{p.name}</b>
                <span className="text-[12px] text-faint">{label(p)}</span>
                <span className="text-[12px] tabular-nums text-faint">{t('value', { value: money(p.accountValueCents) })} · {t('cash', { value: formatCents(p.cashCents) })}</span>
            </button>
        </li>
    );

    return (
        <div className="grid gap-0 md:grid-cols-[minmax(220px,300px)_minmax(0,1fr)]" data-testid="portfolios">
            <div className="border-b border-border md:border-b-0 md:border-r">
                <ul className="row-list">{active.map(row)}</ul>
                <div className="border-t border-border p-3">
                    <button type="button" className={cn('btn btn-ghost h-8 w-full', sel === NEW && 'is-on')} onClick={() => setSel(NEW)} data-testid="portfolio-add"><Plus />{t('add')}</button>
                </div>
                {archived.length > 0 && (
                    <details className="border-t border-border text-[13px]">
                        <summary className="cursor-pointer px-3.5 py-2 text-faint">{t('archived', { count: archived.length })}</summary>
                        <ul className="row-list">{archived.map(row)}</ul>
                    </details>
                )}
            </div>
            <div className="min-w-0">
                {sel === NEW || !current
                    ? <Editor key={NEW} onDone={(id) => { setSel(id); router.refresh(); }} />
                    : <Editor key={current.id} portfolio={current} onDone={() => router.refresh()} onGone={() => { setSel(active.find((p) => p.id !== current.id)?.id ?? NEW); router.refresh(); }} />}
            </div>
        </div>
    );
}

function Editor({ portfolio, onDone, onGone }: { portfolio?: PortfolioRow; onDone: (id: string) => void; onGone?: () => void }) {
    const t = useTranslations('Portfolio');
    const [draft, setDraft] = useState<Draft>({ name: portfolio?.name ?? '', source: portfolio?.source ?? 'manual', role: portfolio?.role ?? 'record' });
    const [pending, start] = useTransition();
    const [deleting, setDeleting] = useState(false);
    const [confirm, setConfirm] = useState('');
    const fail = (e: PortfolioError | 'failed'): void => { toast.error(t(`errors.${e}`)); };
    const changed = !portfolio || draft.name !== portfolio.name || draft.source !== portfolio.source || draft.role !== portfolio.role;
    const locked = !!portfolio && portfolio.records > 0;

    const save = () => start(async () => {
        const res = portfolio ? await updatePortfolio(portfolio.id, draft).catch(() => null) : await createPortfolio(draft).catch(() => null);
        if (!res) return fail('failed');
        if (!res.ok) return fail(res.error);
        toast.success(portfolio ? t('saved') : t('created'));
        onDone((res as { id?: string }).id ?? portfolio!.id);
    });
    const archive = (on: boolean) => start(async () => {
        const res = await archivePortfolio(portfolio!.id, on).catch(() => null);
        if (!res) return fail('failed');
        if (!res.ok) return fail(res.error);
        onDone(portfolio!.id);
    });
    const remove = () => start(async () => {
        const p = portfolio!;
        if (p.records > 0) {
            // The records go with it: save them first
            const csv = await exportPortfolioCsv(p.id).catch(() => null);
            if (!csv?.ok) return fail(csv && !csv.ok ? csv.error : 'failed');
            const url = URL.createObjectURL(new Blob(['﻿' + csv.csv], { type: 'text/csv;charset=utf-8' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = csv.fileName;
            a.click();
            URL.revokeObjectURL(url);
        }
        const res = await deletePortfolio(p.id, confirm).catch(() => null);
        if (!res) return fail('failed');
        if (!res.ok) return fail(res.error);
        toast.success(t('deleted'));
        onGone?.();
    });

    return (
        <div className="flex flex-col gap-4 p-4 text-[13px]" data-testid="portfolio-editor" data-portfolio={portfolio?.id ?? 'new'}>
            <form className="grid gap-2.5" onSubmit={(e) => { e.preventDefault(); save(); }}>
                <label className="grid gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
                    <span className="text-faint">{t('name')}</span>
                    <input className={cn(field, 'w-full max-w-xs')} value={draft.name} maxLength={NAME_MAX} required onChange={(e) => setDraft({ ...draft, name: e.target.value })} data-testid="portfolio-name" />
                </label>
                <label className="grid gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
                    <span className="text-faint">{t('source')}</span>
                    <span className="flex flex-wrap items-center gap-2">
                        <select className={field} value={draft.source} disabled={locked} onChange={(e) => setDraft({ ...draft, source: e.target.value as PortfolioSource })} data-testid="portfolio-source">
                            {PORTFOLIO_SOURCES.map((s) => <option key={s} value={s}>{t(`sources.${s}`)}</option>)}
                        </select>
                        <span className="text-[12px] text-faint">{t('sourceHelp')}</span>
                    </span>
                </label>
                <label className="grid gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
                    <span className="text-faint">{t('role')}</span>
                    <select className={cn(field, 'w-fit')} value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as PortfolioRole })} data-testid="portfolio-role">
                        {PORTFOLIO_ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
                    </select>
                </label>
                <p className="text-[12px] text-faint sm:ms-[7.5rem]">{t('roleHelp')}</p>
                <label className="grid gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
                    <span className="text-faint">{t('currency')}</span>
                    <select className={cn(field, 'w-fit')} value="USD" disabled><option value="USD">USD</option></select>
                </label>
                <div className="flex gap-2 sm:ms-[7.5rem]">
                    <button type="submit" className="btn btn-primary h-8" disabled={pending || !changed || !draft.name.trim()}>{t('save')}</button>
                    {portfolio && changed && <button type="button" className="btn btn-ghost h-8" onClick={() => setDraft({ name: portfolio.name, source: portfolio.source, role: portfolio.role })}>{t('cancel')}</button>}
                </div>
            </form>

            {portfolio && (
                <>
                    <div className="grid gap-1 border-t border-border pt-3 tabular-nums" data-testid="cash-position">
                        <p className="flex items-baseline gap-2"><b>{t('cashPosition')}</b><span className="num text-[16px] font-bold">{formatCents(portfolio.cashCents)}</span></p>
                        <p className="text-[12px] text-faint">{t('cashHow')}</p>
                        <p className="text-[12px]">
                            {portfolio.statementCashCents === null ? <span className="text-faint">{t('noStatement')}</span> : (
                                <>
                                    <span className="text-faint">{t('statementCash', { value: formatCents(portfolio.statementCashCents) })} · </span>
                                    {portfolio.reconciled
                                        ? <span className="text-up">{t('statementMatch')}</span>
                                        : <Link href={`/ledger?account=${encodeURIComponent(portfolio.id)}#reconcile-${portfolio.id}`} className="text-down underline">{t('statementDiff')}</Link>}
                                </>
                            )}
                        </p>
                    </div>
                    <div className="border-t border-border pt-3">
                        <p className="mb-1 font-semibold">{t('holdings')}</p>
                        {portfolio.holdings.length === 0 ? <p className="text-faint">{t('noHoldings')}</p> : (
                            <div className="overflow-x-auto">
                                <table className="data-table text-[12.5px] [&_td]:h-9 [&_th]:h-8">
                                    <thead><tr><th>{t('cols.symbol')}</th><th className="is-num">{t('cols.qty')}</th><th className="is-num">{t('cols.avg')}</th><th>{t('cols.first')}</th><th className="is-num">{t('cols.value')}</th></tr></thead>
                                    <tbody>
                                        {portfolio.holdings.map((h) => (
                                            <tr key={h.symbol} data-symbol={h.symbol}>
                                                <td className="font-semibold">{h.symbol}</td>
                                                <td className="is-num">{+h.qty.toFixed(4)}</td>
                                                <td className="is-num">{h.avgCost === null ? '—' : h.avgCost.toFixed(2)}</td>
                                                <td className="text-faint">{h.firstBuy ?? '—'}</td>
                                                <td className="is-num">{h.marketValueCents === null ? '—' : formatCents(h.marketValueCents)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        <p className="mt-2 text-[12px] text-faint">{t('readOnly')}</p>
                    </div>
                    <div className="flex flex-col gap-2 border-t border-border pt-3">
                        {portfolio.role !== 'record' && <p className="text-[12px] text-down">{t('deleteRoleWarn', { role: t(`roles.${portfolio.role}`) })}</p>}
                        {portfolio.connected && <p className="text-[12px] text-faint">{t('connectedNote')}</p>}
                        <div className="flex flex-wrap gap-2">
                            <button type="button" className="btn btn-ghost h-8" disabled={pending} onClick={() => archive(!portfolio.archivedAt)} data-testid="portfolio-archive">
                                {portfolio.archivedAt ? <><ArchiveRestore />{t('unarchive')}</> : <><Archive />{t('archive')}</>}
                            </button>
                            <button type="button" className="btn btn-ghost h-8 text-down" disabled={pending || portfolio.connected} onClick={() => setDeleting(!deleting)} data-testid="portfolio-delete"><Trash2 />{t('delete')}</button>
                        </div>
                        {deleting && (
                            <div className="flex flex-col gap-2 rounded-lg border border-border p-3" role="alertdialog" aria-label={t('delete')}>
                                <p>{portfolio.records > 0 ? t('deleteWithRecords', { count: portfolio.records, name: portfolio.name }) : t('deleteEmpty')}</p>
                                {portfolio.records > 0 && <input className={cn(field, 'max-w-xs')} value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label={t('name')} data-testid="portfolio-confirm" />}
                                <div className="flex flex-wrap gap-2">
                                    <button type="button" className="btn btn-primary h-8" disabled={pending || (portfolio.records > 0 && confirm.trim() !== portfolio.name)} onClick={remove}>
                                        {portfolio.records > 0 ? t('deleteConfirm') : t('delete')}
                                    </button>
                                    {portfolio.records > 0 && !portfolio.archivedAt && <button type="button" className="btn btn-ghost h-8" onClick={() => archive(true)}>{t('archive')}</button>}
                                    <button type="button" className="btn btn-ghost h-8" onClick={() => setDeleting(false)}>{t('cancel')}</button>
                                </div>
                            </div>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}
