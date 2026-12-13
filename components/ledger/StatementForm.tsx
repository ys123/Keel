'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { saveStatement } from '@/lib/actions/ledger.actions';

// Type in what Schwab's Positions page (or the monthly statement) shows; the ledger is checked against it.
export default function StatementForm({ symbols, account }: { symbols: string[]; account?: string }) {
    const t = useTranslations('LedgerPage');
    const router = useRouter();
    const [asOf, setAsOf] = useState(() => new Date().toISOString().slice(0, 10));
    const [cash, setCash] = useState('');
    const [rows, setRows] = useState(() => (symbols.length ? symbols : ['']).map((symbol) => ({ symbol, qty: '' })));
    const [busy, setBusy] = useState(false);

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        setBusy(true);
        const r = await saveStatement({ asOf, cash, positions: rows.filter((p) => p.symbol.trim()), account });
        setBusy(false);
        if (!r.ok) return toast.error(t(`errors.${r.error}`));
        toast.success(t('statementSaved'));
        router.refresh();
    };

    return (
        <form onSubmit={submit} className="flex flex-col gap-2.5 p-4 text-[13px]">
            <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1">{t('asOf')}<Input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} required /></label>
                <label className="flex flex-col gap-1">{t('cash')}<Input inputMode="decimal" placeholder="6.54" value={cash} onChange={(e) => setCash(e.target.value)} required /></label>
            </div>
            {rows.map((row, i) => (
                <div key={i} className="grid grid-cols-2 gap-2">
                    <Input placeholder={t('symbol')} value={row.symbol} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, symbol: e.target.value.toUpperCase() } : r)))} />
                    <Input inputMode="decimal" placeholder={t('shares')} value={row.qty} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, qty: e.target.value } : r)))} />
                </div>
            ))}
            <div className="flex gap-2">
                <button type="button" className="btn btn-ghost h-8" onClick={() => setRows([...rows, { symbol: '', qty: '' }])}>{t('addRow')}</button>
                <button type="submit" className="btn btn-primary h-8" disabled={busy}>{t('checkLedger')}</button>
            </div>
        </form>
    );
}
