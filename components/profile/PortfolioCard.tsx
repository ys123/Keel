'use client';

import { useRef, useState, useTransition, type ReactNode } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Archive, ArchiveRestore, Lock, Plus, Trash2 } from 'lucide-react';
import InfoTip, { TipText } from '@/components/ui/info-tip';
import { archivePortfolio, createPortfolio, deletePortfolio, exportPortfolioCsv, updatePortfolio, type PortfolioRow } from '@/lib/actions/portfolio.actions';
import { REINVESTMENT_MODES, reinvestmentMode, type ReinvestmentMode } from '@/lib/ledger/reinvestment';
import { NAME_MAX, PORTFOLIO_ROLES, PORTFOLIO_SOURCES, type PortfolioError, type PortfolioRole, type PortfolioSource } from '@/lib/portfolio-rules';
import { ROLLOVER_MODES, rolloverMode, type RolloverMode } from '@/lib/ledger/rollover';
import { formatCents, parseCents } from '@/lib/ledger/money';
import { cn } from '@/lib/utils';

// A locked control looks locked (dimmed, no-entry cursor), not like a dead dropdown
const field = 'h-8 rounded-md border border-input bg-transparent px-2 disabled:cursor-not-allowed disabled:opacity-60';
// Field name with its explanation behind an (i) at its top right (long help text stays out of the form)
const Label = ({ htmlFor, text, tip }: { htmlFor: string; text: string; tip?: ReactNode }) => (
    <span className="flex items-start gap-0.5 text-faint">
        <label htmlFor={htmlFor}>{text}</label>
        {tip && <InfoTip label={text} className="-mt-1.5 size-4">{tip}</InfoTip>}
    </span>
);
type Draft = { name: string; source: PortfolioSource; role: PortfolioRole; reinvestmentMode: ReinvestmentMode; rolloverMode: RolloverMode; reserve: string };
function draftOf(p?: PortfolioRow): Draft {
    return {
        name: p?.name ?? '', source: p?.source ?? 'manual', role: p?.role ?? 'record',
        reinvestmentMode: reinvestmentMode(p?.reinvestmentMode), rolloverMode: rolloverMode(p?.rolloverMode),
        reserve: ((p?.cashReserveCents ?? 0) / 100).toFixed(2),
    };
}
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
    const [draft, setDraft] = useState<Draft>(() => draftOf(portfolio));
    const reserve = draft.role !== 'stock' && draft.rolloverMode === 'off' ? 0 :
        /^\d{1,9}(?:\.\d{1,2})?$/.test(draft.reserve) ? parseCents(draft.reserve) : null;
    const [pending, start] = useTransition();
    const [action, setAction] = useState<'archive' | 'delete' | null>(null);
    const [confirm, setConfirm] = useState('');
    const trigger = useRef<HTMLButtonElement>(null);
    const cancel = useRef<HTMLButtonElement>(null);
    const ask = (button: HTMLButtonElement, kind: 'archive' | 'delete') => {
        trigger.current = button;
        setConfirm('');
        setAction(kind);
    };
    const fail = (e: PortfolioError | 'failed'): void => { toast.error(t(`errors.${e}`)); };
    const changed = !portfolio || draft.name !== portfolio.name || draft.source !== portfolio.source || draft.role !== portfolio.role || draft.reinvestmentMode !== reinvestmentMode(portfolio.reinvestmentMode)
        || draft.rolloverMode !== rolloverMode(portfolio.rolloverMode) || reserve !== (portfolio.cashReserveCents ?? 0);
    const locked = !!portfolio && portfolio.records > 0;
    const idp = `portfolio-${portfolio?.id ?? 'new'}`;

    const save = () => start(async () => {
        if (reserve === null) return;
        const input = { name: draft.name, source: draft.source, role: draft.role, reinvestmentMode: draft.reinvestmentMode,
            rolloverMode: draft.rolloverMode, cashReserveCents: reserve };
        const res = portfolio ? await updatePortfolio(portfolio.id, input).catch(() => null) : await createPortfolio(input).catch(() => null);
        if (!res) return fail('failed');
        if (!res.ok) return fail(res.error);
        toast.success(portfolio ? t('saved') : t('created'));
        onDone((res as { id?: string }).id ?? portfolio!.id);
    });
    const archive = (on: boolean) => start(async () => {
        const res = await archivePortfolio(portfolio!.id, on).catch(() => null);
        if (!res) return fail('failed');
        if (!res.ok) return fail(res.error);
        setAction(null);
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
        setAction(null);
        toast.success(t('deleted'));
        onGone?.();
    });

    return (
        <div className="flex flex-col gap-4 p-4 text-[13px]" data-testid="portfolio-editor" data-portfolio={portfolio?.id ?? 'new'}>
            <form className="grid gap-2.5" onSubmit={(e) => { e.preventDefault(); save(); }}>
                <div className="grid gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
                    <Label htmlFor={`${idp}-name`} text={t('name')} />
                    <input id={`${idp}-name`} className={cn(field, 'w-full max-w-xs')} value={draft.name} maxLength={NAME_MAX} required onChange={(e) => setDraft({ ...draft, name: e.target.value })} data-testid="portfolio-name" />
                </div>
                <div className="grid gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
                    <Label htmlFor={`${idp}-source`} text={t('source')} tip={<><TipText>{t('sourceHelp')}</TipText>{locked && <TipText>{t('lockedWhy', { count: portfolio!.records })}</TipText>}</>} />
                    <span className="flex flex-wrap items-center gap-2">
                        <select id={`${idp}-source`} className={field} value={draft.source} disabled={locked} aria-describedby={locked ? `${idp}-locked` : undefined} onChange={(e) => setDraft({ ...draft, source: e.target.value as PortfolioSource })} data-testid="portfolio-source">
                            {PORTFOLIO_SOURCES.map((s) => <option key={s} value={s}>{t(`sources.${s}`)}</option>)}
                        </select>
                        {locked && <span id={`${idp}-locked`} className="inline-flex items-center gap-1 text-[12px] text-faint" title={t('lockedWhy', { count: portfolio!.records })} data-testid="portfolio-source-locked"><Lock className="size-3" aria-hidden />{t('lockedBadge')}</span>}
                    </span>
                </div>
                <div className="grid gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
                    <Label htmlFor={`${idp}-role`} text={t('role')} tip={<TipText>{t('roleHelp')}</TipText>} />
                    <select id={`${idp}-role`} className={cn(field, 'w-fit')} value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as PortfolioRole, reserve: '0.00', rolloverMode: e.target.value === 'etf' ? draft.rolloverMode : 'off', reinvestmentMode: e.target.value !== 'etf' && draft.reinvestmentMode === 'dca' ? 'cash' : draft.reinvestmentMode })} data-testid="portfolio-role">
                        {PORTFOLIO_ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
                    </select>
                </div>
                <div className="grid gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
                    <Label htmlFor={`${idp}-currency`} text={t('currency')} tip={<TipText>{t('currencyFixed')}</TipText>} />
                    <select id={`${idp}-currency`} className={cn(field, 'w-fit')} value="USD" disabled><option value="USD">USD</option></select>
                </div>
                <div className="grid gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
                    <Label htmlFor={`${idp}-reinvestment`} text={t('reinvestment')} tip={<TipText>{t('reinvestmentHelp')}</TipText>} />
                    <select id={`${idp}-reinvestment`} className={cn(field, 'w-fit max-w-full')} value={draft.reinvestmentMode} onChange={e => setDraft({ ...draft, reinvestmentMode: e.target.value as ReinvestmentMode })} data-testid="portfolio-reinvestment">
                        {REINVESTMENT_MODES.filter(mode => mode !== 'dca' || draft.role === 'etf').map(mode => <option key={mode} value={mode}>{t(`reinvestmentModes.${mode}`)}</option>)}
                    </select>
                </div>
                {draft.role === 'etf' && <>
                    <div className="grid gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
                        <Label htmlFor={`${idp}-rollover`} text={t('rollover')} />
                        <select id={`${idp}-rollover`} className={cn(field, 'w-fit max-w-full')} value={draft.rolloverMode}
                            onChange={e => setDraft({ ...draft, rolloverMode: e.target.value as RolloverMode })}
                            aria-describedby={`${idp}-rollover-help`} data-testid="portfolio-rollover">
                            {ROLLOVER_MODES.map(mode => <option key={mode} value={mode}>{t(`rolloverModes.${mode}`)}</option>)}
                        </select>
                    </div>
                    <p id={`${idp}-rollover-help`} className="text-[12px] text-faint sm:ms-[7.5rem]">{t(`rolloverHelp.${draft.rolloverMode}`)}</p>
                </>}
                {(draft.role === 'stock' || draft.rolloverMode !== 'off') && <div className="grid gap-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
                        <Label htmlFor={`${idp}-reserve`} text={t('reserve')} />
                        <input id={`${idp}-reserve`} className={cn(field, 'w-full max-w-36')} inputMode="decimal"
                            value={draft.reserve} onChange={e => setDraft({ ...draft, reserve: e.target.value })}
                            aria-invalid={reserve === null} data-testid="portfolio-reserve" />
                        <p className={cn('text-[12px] sm:col-start-2', reserve === null ? 'text-down' : 'text-faint')}>
                            {t(reserve === null ? 'reserveInvalid' : draft.role === 'stock' ? 'stockReserveHelp' : 'reserveHelp')}
                        </p>
                </div>}
                <div className="flex gap-2 sm:ms-[7.5rem]">
                    <button type="submit" className="btn btn-primary h-8" disabled={pending || !changed || !draft.name.trim() || reserve === null}>{t('save')}</button>
                    {portfolio && changed && <button type="button" className="btn btn-ghost h-8" onClick={() => setDraft(draftOf(portfolio))}>{t('cancel')}</button>}
                </div>
            </form>

            {portfolio && (
                <>
                    <div className="grid gap-1 border-t border-border pt-3 tabular-nums" data-testid="cash-position">
                        <p className="flex items-baseline gap-2"><b className="inline-flex items-start gap-0.5">{t('cashPosition')}<InfoTip label={t('cashPosition')} className="-mt-1 size-4"><TipText>{t('cashHow')}</TipText></InfoTip></b><span className="num text-[16px] font-bold">{formatCents(portfolio.cashCents)}</span></p>
                        {portfolio.dividendsNetCents !== undefined && <dl className="grid grid-cols-2 gap-2 text-[12px]" data-testid="portfolio-dividends">
                            <div><dt className="text-faint">{t('netDividends')}</dt><dd className="num font-semibold">{formatCents(portfolio.dividendsNetCents)}</dd></div>
                            <div><dt className="text-faint">{t('recordedReinvestments')}</dt><dd className="num font-semibold">{formatCents(portfolio.reinvestedCents ?? 0)} <span className="text-faint">{t('reinvestmentCount', { n: portfolio.reinvestmentCount ?? 0 })}</span></dd></div>
                        </dl>}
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
                        <p className="mb-1 inline-flex items-start gap-0.5 font-semibold">{t('holdings')}<InfoTip label={t('holdings')} className="-mt-1 size-4"><TipText>{t('readOnly')}</TipText></InfoTip></p>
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
                    </div>
                    <div className="flex flex-col gap-2 border-t border-border pt-3">
                        {portfolio.role !== 'record' && <p className="text-[12px] text-down">{t('deleteRoleWarn', { role: t(`roles.${portfolio.role}`) })}</p>}
                        {portfolio.connected && <p className="text-[12px] text-faint">{t('connectedNote')}</p>}
                        <div className="flex flex-wrap gap-2">
                            <button type="button" className="btn btn-ghost h-8" disabled={pending} onClick={e => portfolio.archivedAt ? archive(false) : ask(e.currentTarget, 'archive')} data-testid="portfolio-archive">
                                {portfolio.archivedAt ? <><ArchiveRestore />{t('unarchive')}</> : <><Archive />{t('archive')}</>}
                            </button>
                            <button type="button" className="btn btn-ghost h-8 text-down" disabled={pending || portfolio.connected} onClick={e => ask(e.currentTarget, 'delete')} data-testid="portfolio-delete"><Trash2 />{t('delete')}</button>
                        </div>
                        <Dialog open={action !== null} onOpenChange={open => { if (!open && !pending) setAction(null); }}>
                            <DialogContent role="alertdialog" showCloseButton={false} className="max-h-[85dvh] overflow-y-auto break-words p-4 text-sm sm:max-w-md"
                                onOpenAutoFocus={e => { e.preventDefault(); cancel.current?.focus(); }}
                                onCloseAutoFocus={e => { e.preventDefault(); trigger.current?.focus(); }}>
                                <DialogTitle>{action === 'archive' ? t('archiveTitle', { name: portfolio.name }) : t('delete')}</DialogTitle>
                                <DialogDescription asChild>
                                    <div className="space-y-2">
                                        <p>{action === 'archive' ? t('archiveEffect') : portfolio.records > 0 ? t('deleteWithRecords', { count: portfolio.records, name: portfolio.name }) : t('deleteEmpty')}</p>
                                        {portfolio.role !== 'record' && !portfolio.archivedAt && <p className="text-down">{t('deleteRoleWarn', { role: t(`roles.${portfolio.role}`) })}</p>}
                                    </div>
                                </DialogDescription>
                                {action === 'delete' && portfolio.records > 0 && <input className={cn(field, 'w-full min-w-0')} value={confirm}
                                    onChange={e => setConfirm(e.target.value)} aria-label={t('name')} data-testid="portfolio-confirm" />}
                                <div className="flex flex-wrap justify-end gap-2">
                                    <button ref={cancel} type="button" className="btn btn-ghost min-h-11" disabled={pending} onClick={() => setAction(null)}>{t('cancel')}</button>
                                    {action === 'archive'
                                        ? <button type="button" className="btn btn-primary min-h-11" disabled={pending} onClick={() => archive(true)}>{t('archive')}</button>
                                        : <button type="button" className="btn btn-primary min-h-11" disabled={pending || action !== 'delete' || (portfolio.records > 0 && confirm.trim() !== portfolio.name)} onClick={remove}>
                                            {portfolio.records > 0 ? t('deleteConfirm') : t('delete')}
                                        </button>}
                                </div>
                            </DialogContent>
                        </Dialog>
                    </div>
                </>
            )}
        </div>
    );
}
