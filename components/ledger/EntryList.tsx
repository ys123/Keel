'use client';

import { useRef, useState } from 'react';
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { Trash2 } from 'lucide-react';
import { deleteManualEntry, type LedgerEntry } from '@/lib/actions/ledger.actions';
import { recordKind } from '@/lib/ledger/record-filters';
import { formatCents } from '@/lib/ledger/money';
import InfoTip, { TipText } from '@/components/ui/info-tip';

/** R56: the fill quality numbers of one buy, as /performance shows them */
export type FillMark = { vsOpenPct: number | null; vsTypicalPct: number | null; vsIexPct: number | null; limit: number | null; withinLimit: boolean | null; savingsCents: number | null };

const pct = (x: number | null) => (x === null ? '—' : `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)}%`);

export default function EntryList({ entries, marks = {}, portfolioName = "", inspect, names }: {
    inspect?: (row: LedgerEntry) => void; names?: Record<string, string>; entries: LedgerEntry[]; marks?: Record<string, FillMark>; portfolioName?: string }) {
    const t = useTranslations('LedgerPage');
    const finance = useTranslations('Finance');
    const router = useRouter();
    const [selected, setSelected] = useState<LedgerEntry | null>(null);
    const [busy, setBusy] = useState(false);
    const submitting = useRef(false);
    const cancel = useRef<HTMLButtonElement>(null);
    const trigger = useRef<HTMLButtonElement | null>(null);
    const label = (e: LedgerEntry) => e.kind === 'fill' ? (e.reinvestment ? t('reinvestment') : e.qty > 0 ? t('buy') : t('sell')) : t(`types.${e.type}`);
    if (!entries.length) return <p className="p-4 text-[13px] text-faint">{t('noEntries')}</p>;

    const remove = async () => {
        if (!selected || submitting.current) return;
        submitting.current = true;
        setBusy(true);
        try {
            const r = await deleteManualEntry(selected.kind, selected.id);
            if (!r.ok) { toast.error(t(`errors.${r.error}`)); return; }
            setSelected(null);
            router.refresh();
        } catch { toast.error(t('errors.failed')); }
        finally { submitting.current = false; setBusy(false); }
    };

    return (
        <div className="overflow-x-auto">
            <table className="w-full text-[13px] tabular-nums">
                <thead className="whitespace-nowrap text-faint">
                    <tr className="text-start">
                        <th className="px-3.5 py-2 text-start font-medium">{t('date')}</th>
                        <th className="px-2 py-2 text-start font-medium">{t('what')}</th>
                        <th className="px-2 py-2 text-start font-medium">{t('symbol')}</th>
                        <th className="px-2 py-2 text-end font-medium">{t('shares')}</th>
                        <th className="px-2 py-2 text-end font-medium">{t('price')}</th>
                        <th className="px-3.5 py-2 text-end font-medium">{t('amount')}</th>
                        <th />
                    </tr>
                </thead>
                <tbody>
                    {entries.map((e) => (
                        <tr key={`${e.kind}-${e.id}`} id={inspect ? `entry-${e.id}` : undefined} className="border-t border-line">
                            <td className="px-3.5 py-2 whitespace-nowrap">
                                {inspect ? <button type="button" className="finance-link" onClick={() => inspect(e)}>{e.postedDate}</button> : e.postedDate}
                                {names?.[e.id] && <span className="block text-[11px] text-faint">{names[e.id]}</span>}
                                {e.effectiveDate !== e.postedDate && <span className="block text-[11px] text-faint">{t('asOfDate', { date: e.effectiveDate })}</span>}
                            </td>
                            <td className="px-2 py-2">
                                {inspect ? finance(recordKind(e)) : e.kind === 'fill' ? (e.reinvestment ? t('reinvestment') : e.qty > 0 ? t('buy') : t('sell')) : t(`types.${e.type}`)}
                                {e.source === 'manual' && <span className="pill ms-1.5">{t('manual')}</span>}
                            </td>
                            <td className="px-2 py-2 font-semibold">{e.symbol}</td>
                            <td className="px-2 py-2 text-end">{e.kind === 'fill' ? e.qty : ''}</td>
                            <td className="px-2 py-2 text-end">
                                {e.kind === 'fill' ? (
                                    <span className="inline-flex items-center justify-end gap-1">
                                        {inspect && <span className="unit-count">{e.qty} × </span>}{e.price}
                                        {marks[e.id] && (
                                            <InfoTip label={t('qualityLabel')} guide="fill-quality" align="end">
                                                <TipText>{t('qualityMark', {
                                                    open: pct(marks[e.id].vsOpenPct), typical: pct(marks[e.id].vsTypicalPct), iex: pct(marks[e.id].vsIexPct),
                                                    limit: marks[e.id].limit === null ? '—' : (marks[e.id].limit! / 100).toFixed(2),
                                                    savings: marks[e.id].savingsCents === null ? '—' : formatCents(marks[e.id].savingsCents!),
                                                })}</TipText>
                                            </InfoTip>
                                        )}
                                    </span>
                                ) : ''}
                            </td>
                            <td className={`px-3.5 py-2 text-end ${e.amountCents < 0 ? 'text-down' : ''}`}>{formatCents(e.amountCents)}</td>
                            <td className="pe-2">
                                {e.source === 'manual' && (
                                    <button type="button" className="icon-btn" aria-label={t('delete')} title={t('delete')} onClick={(event) => { trigger.current = event.currentTarget; setSelected(e); }}><Trash2 /></button>
                                )}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <Dialog open={selected !== null} onOpenChange={open => { if (!open && !submitting.current) setSelected(null); }}>
                <DialogContent showCloseButton={false} onOpenAutoFocus={event => { event.preventDefault(); cancel.current?.focus(); }}
                    onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }}
                    onEscapeKeyDown={event => { if (submitting.current) event.preventDefault(); }}
                    onInteractOutside={event => event.preventDefault()}>
                    <DialogTitle>{t('deleteConfirmTitle')}</DialogTitle>
                    <DialogDescription>{t('deleteConfirmHelp')}</DialogDescription>
                    {selected && <p className="rounded-lg border border-line p-3 text-sm tabular-nums">{names?.[selected.id] ?? portfolioName} · {selected.postedDate} · {label(selected)} · {selected.symbol || '—'} · {formatCents(selected.amountCents)}</p>}
                    <DialogFooter>
                        <button ref={cancel} type="button" className="btn" disabled={busy} onClick={() => setSelected(null)}>{t('deleteCancel')}</button>
                        <button type="button" className="btn text-down border border-down" disabled={busy} onClick={remove}>{t('deleteConfirm')}</button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
