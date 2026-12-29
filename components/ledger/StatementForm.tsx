'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { X } from 'lucide-react';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { saveStatement } from '@/lib/actions/ledger.actions';

export type StatementDraft = { asOf: string; cash: string; rows: { symbol: string; qty: string }[] };

// Type in what Schwab's Positions page (or the monthly statement) shows; the ledger is checked against it.
export default function StatementForm({ symbols, account, drafts }: { symbols: string[]; account: string; drafts?: Map<string, StatementDraft> }) {
    const t = useTranslations('LedgerPage');
    const removeLabel = useTranslations('ProfileUI')('removeRow');
    const router = useRouter();
    const saved = drafts?.get(account);
    const [asOf, setAsOf] = useState(() => saved?.asOf ?? nowInNewYork().date);
    const [cash, setCash] = useState(saved?.cash ?? '');
    const [rows, setRows] = useState(() => saved?.rows ?? (symbols.length ? symbols : ['']).map((symbol) => ({ symbol, qty: '' })));
    const [busy, setBusy] = useState(false);

    useEffect(() => { drafts?.set(account, { asOf, cash, rows }); }, [account, asOf, cash, drafts, rows]);

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        if (busy || !account) return;
        if (rows.some(r => !!r.symbol.trim() !== !!r.qty.trim())) return void toast.error(t('errors.invalid'));
        setBusy(true);
        const r = await saveStatement({ asOf, cash, positions: rows.filter(p => p.symbol.trim()), account }).catch(() => null);
        setBusy(false);
        if (!r) return void toast.error(t('errors.failed'));
        if (!r.ok) return toast.error(t(`errors.${r.error}`));
        toast.success(t('statementSaved'));
        router.refresh();
    };

    return (
        <form onSubmit={submit} className="flex flex-col gap-2.5 p-4 text-[13px]">
            <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1">{t('asOf')}<Input type="date" max={nowInNewYork().date} value={asOf} onChange={(e) => setAsOf(e.target.value)} required /></label>
                <label className="flex flex-col gap-1">{t('cash')}<Input inputMode="decimal" placeholder="6.54" value={cash} onChange={(e) => setCash(e.target.value)} required /></label>
            </div>
            {rows.map((row, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
                    <Input aria-label={t('symbol')} placeholder={t('symbol')} value={row.symbol} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, symbol: e.target.value.toUpperCase() } : r)))} />
                    <Input aria-label={t('shares')} inputMode="decimal" placeholder={t('shares')} value={row.qty} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, qty: e.target.value } : r)))} />
                    <button className="icon-btn" type="button" aria-label={removeLabel} onClick={() => setRows(rows.filter((_, j) => j !== i))}><X /></button>
                </div>
            ))}
            <div className="profile-row justify-between">
                <button type="button" disabled={rows.length >= 50} className="btn btn-ghost h-8" onClick={() => setRows([...rows, { symbol: '', qty: '' }])}>{t('addRow')}</button>
                <button type="submit" className="btn btn-primary h-8" disabled={busy}>{t('checkLedger')}</button>
            </div>
        </form>
    );
}
