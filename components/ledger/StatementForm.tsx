'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { Input } from '@/components/ui/input';
import { X } from 'lucide-react';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { saveStatement } from '@/lib/actions/ledger.actions';

export type StatementDraft = { asOf: string; cash: string; rows: { symbol: string; qty: string }[]; cashOnly?: boolean };

// Type in what the broker's Positions page (or the monthly statement) shows; the ledger is checked against it.
// `symbols` are holdings already in the ledger — never the plan basket: a new account holding only cash confirms
// "cash only, no positions" instead of inventing a 0-share row for the planned ETF.
export default function StatementForm({ symbols, account, drafts }: { symbols: string[]; account: string; drafts?: Map<string, StatementDraft> }) {
    const t = useTranslations('LedgerPage');
    const removeLabel = useTranslations('ProfileUI')('removeRow');
    const router = useRouter();
    const saved = drafts?.get(account);
    const [asOf, setAsOf] = useState(() => saved?.asOf ?? nowInNewYork().date);
    const [cash, setCash] = useState(saved?.cash ?? '');
    const [cashOnly, setCashOnly] = useState(() => saved?.cashOnly ?? symbols.length === 0);
    const [rows, setRows] = useState(() => saved?.rows ?? (symbols.length ? symbols : ['']).map((symbol) => ({ symbol, qty: '' })));
    const [busy, setBusy] = useState(false);
    const qtyRefs = useRef<(HTMLInputElement | null)[]>([]);
    const symbolRefs = useRef<(HTMLInputElement | null)[]>([]);

    useEffect(() => { drafts?.set(account, { asOf, cash, rows, cashOnly }); }, [account, asOf, cash, cashOnly, drafts, rows]);

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        if (busy || !account) return;
        if (!cashOnly) {
            // Raw-input check, same rule as the server: a symbol with an empty quantity is unfinished, not zero.
            const missingQty = rows.findIndex(r => r.symbol.trim() && !r.qty.trim());
            if (missingQty >= 0) {
                toast.error(t('errors.sharesRequired', { symbol: rows[missingQty].symbol.trim().toUpperCase() }));
                qtyRefs.current[missingQty]?.focus();
                return;
            }
            // No filled row at all is not a cash-only statement until the box is ticked (L6-10).
            if (!rows.some(r => r.symbol.trim())) return void toast.error(t('errors.cashOnlyRequired'));
            const missingSymbol = rows.findIndex(r => !r.symbol.trim() && r.qty.trim());
            if (missingSymbol >= 0) {
                toast.error(t('errors.symbolRequired'));
                symbolRefs.current[missingSymbol]?.focus();
                return;
            }
        }
        setBusy(true);
        const positions = cashOnly ? [] : rows.filter(p => p.symbol.trim());
        const r = await saveStatement({ asOf, cash, positions, cashOnly, account }).catch(() => null);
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
            <label className="flex items-center gap-2">
                <input type="checkbox" checked={cashOnly} onChange={(e) => setCashOnly(e.target.checked)} />
                <span>{t('cashOnly')}</span>
            </label>
            {cashOnly && symbols.length > 0 && <p className="text-faint">{t('cashOnlyWithHoldings')}</p>}
            {!cashOnly && rows.map((row, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
                    <Input ref={(el) => { symbolRefs.current[i] = el; }} aria-label={t('symbol')} placeholder={t('symbol')} value={row.symbol} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, symbol: e.target.value.toUpperCase() } : r)))} />
                    <Input ref={(el) => { qtyRefs.current[i] = el; }} aria-label={t('shares')} inputMode="decimal" placeholder={t('shares')} value={row.qty} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, qty: e.target.value } : r)))} />
                    <button className="icon-btn" type="button" aria-label={removeLabel} onClick={() => setRows(rows.filter((_, j) => j !== i))}><X /></button>
                </div>
            ))}
            <div className="profile-row justify-between">
                {!cashOnly
                    ? <button type="button" disabled={rows.length >= 50} className="btn btn-ghost h-8" onClick={() => setRows([...rows, { symbol: '', qty: '' }])}>{t('addRow')}</button>
                    : <span />}
                <button type="submit" className="btn btn-primary h-8" disabled={busy}>{t('checkLedger')}</button>
            </div>
        </form>
    );
}
