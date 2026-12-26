'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { addManualCashFlow, addManualFill } from '@/lib/actions/ledger.actions';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { CASH_FLOW_TYPES } from '@/lib/ledger/types';

// For what the CSV doesn't have yet. A negative quantity is a manual sell and needs a reason.
// R60: the row goes to the Portfolio picked (default: the one the ledger page shows, else the ETF one)
export default function ManualEntryForm({ portfolios = [], initial }: { portfolios?: { id: string; name: string }[]; initial?: string }) {
    const t = useTranslations('LedgerPage');
    const router = useRouter();
    const [kind, setKind] = useState<'fill' | 'cash_flow'>('fill');
    const [f, setF] = useState({ date: nowInNewYork().date, symbol: '', qty: '', price: '', fees: '', type: 'deposit', amount: '', note: '' });
    const [reinvestment, setReinvestment] = useState(false);
    const [busy, setBusy] = useState(false);
    const [account, setAccount] = useState(initial ?? portfolios[0]?.id ?? '');
    const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        setBusy(true);
        const r = kind === 'fill'
            ? await addManualFill({ date: f.date, symbol: f.symbol, qty: Number(f.qty), price: Number(f.price), fees: f.fees, note: f.note, account, reinvestment })
            : await addManualCashFlow({ date: f.date, type: f.type, amount: f.amount, symbol: f.symbol, note: f.note, account });
        setBusy(false);
        if (!r.ok) return toast.error(t(`errors.${r.error}`));
        toast.success(t('entryAdded'));
        setF({ ...f, qty: '', price: '', fees: '', amount: '', note: '' });
        setReinvestment(false);
        router.refresh();
    };

    return (
        <form onSubmit={submit} className="flex flex-col gap-2.5 p-4 text-[13px]">
            {portfolios.length > 1 && (
                <label className="flex items-center gap-2">
                    <span className="text-faint">{t('manualPortfolio')}</span>
                    <select value={account} onChange={(e) => setAccount(e.target.value)} className="h-8 rounded-md border border-input bg-transparent px-2" data-testid="manual-portfolio">
                        {portfolios.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                </label>
            )}
            <div className="flex gap-2">
                <button type="button" className={`btn btn-ghost h-8 ${kind === 'fill' ? 'is-on' : ''}`} onClick={() => setKind('fill')}>{t('kindFill')}</button>
                <button type="button" className={`btn btn-ghost h-8 ${kind === 'cash_flow' ? 'is-on' : ''}`} onClick={() => setKind('cash_flow')}>{t('kindCashFlow')}</button>
            </div>
            <div className="grid grid-cols-2 gap-2">
                <Input type="date" max={nowInNewYork().date} value={f.date} onChange={set('date')} required />
                <Input placeholder={t('symbol')} value={f.symbol} onChange={(e) => setF({ ...f, symbol: e.target.value.toUpperCase() })} required={kind === 'fill'} />
                {kind === 'fill' ? (
                    <>
                        <Input inputMode="decimal" placeholder={t('sharesSigned')} value={f.qty} onChange={set('qty')} required />
                        <Input inputMode="decimal" placeholder={t('price')} value={f.price} onChange={set('price')} required />
                        <Input inputMode="decimal" placeholder={t('fees')} value={f.fees} onChange={set('fees')} />
                        <label className="flex items-center gap-2"><input type="checkbox" checked={reinvestment} onChange={e => setReinvestment(e.target.checked)} />{t('reinvestment')}</label>
                    </>
                ) : (
                    <>
                        <select value={f.type} onChange={set('type')} className="h-9 rounded-md border border-input bg-transparent px-2">
                            {CASH_FLOW_TYPES.map((type) => <option key={type} value={type}>{t(`types.${type}`)}</option>)}
                        </select>
                        <Input inputMode="decimal" placeholder={t('amountSigned')} value={f.amount} onChange={set('amount')} required />
                    </>
                )}
                <Input className="col-span-2" placeholder={t('note')} value={f.note} onChange={set('note')} />
            </div>
            <button type="submit" className="btn btn-primary h-8 self-start" disabled={busy}>{t('addEntry')}</button>
        </form>
    );
}
