'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { addManualCashFlow, addManualFill } from '@/lib/actions/ledger.actions';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { CASH_FLOW_TYPES } from '@/lib/ledger/types';
import { formatCents, parseCents, parsePrice, parseQty, productCents } from '@/lib/ledger/money';

const emptyFields = () => ({ date: nowInNewYork().date, symbol: '', qty: '', price: '', fees: '', type: 'deposit', amount: '', note: '' });
export type ManualDraft = { fields: ReturnType<typeof emptyFields>; kind: 'fill' | 'cash_flow'; sell: boolean; out: boolean; reinvestment: boolean };

// Directions are explicit in the UI. Keep signed quantities and signed dollar strings at the action boundary.
export default function ManualEntryForm({ portfolios, initial, drafts }: { portfolios: { id: string; name: string }[]; initial?: string; drafts?: Map<string, ManualDraft> }) {
    const t = useTranslations('LedgerPage');
    const ui = useTranslations('ProfileUI');
    const router = useRouter();
    const account = portfolios.find(p => p.id === initial) ?? portfolios[0];
    const saved = account && drafts?.get(account.id);
    const [kind, setKind] = useState<ManualDraft['kind']>(saved?.kind ?? 'fill');
    const [sell, setSell] = useState(saved?.sell ?? false);
    const [out, setOut] = useState(saved?.out ?? false);
    const [f, setF] = useState(saved?.fields ?? emptyFields);
    const [reinvestment, setReinvestment] = useState(saved?.reinvestment ?? false);
    useEffect(() => {
        if (account) drafts?.set(account.id, { fields: f, kind, sell, out, reinvestment });
    }, [account, drafts, f, kind, sell, out, reinvestment]);
    const [confirm, setConfirm] = useState(false);
    // Keep the reviewed values stable through the dialog's exit animation and submit exactly that draft.
    const [review, setReview] = useState<{
        account: string; name: string; fields: ManualDraft['fields']; direction: string; fill: boolean;
        qty: number; price: number; fees: number; cents: number; out: boolean; reinvestment: boolean;
    }>();
    const [busy, setBusy] = useState(false);
    const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
    const fill = kind === 'fill';
    const qty = (parseQty(f.qty.trim()) ?? NaN) * (sell ? -1 : 1);
    const price = parsePrice(f.price) ?? NaN;
    const fees = f.fees ? parseCents(f.fees) : 0;
    const cash = parseCents(f.amount);
    const cents = fill ? -productCents(qty, price) - (fees ?? NaN) : (cash ?? NaN) * (out ? -1 : 1);
    const validAmount = Number.isSafeInteger(cents) && (fill
        ? Number.isFinite(price) && price > 0 && fees !== null && fees >= 0 && (sell ? qty < 0 && cents > 0 : qty > 0 && cents < 0)
        : cash !== null && cash > 0);
    const direction = fill ? t(sell ? 'sell' : 'buy') : ui(out ? 'out' : 'in');
    const check = (e: FormEvent) => {
        e.preventDefault();
        if (!account || busy || !validAmount || (fill && (!f.symbol.trim() || (sell && !f.note.trim())))) {
            toast.error(t('errors.invalid'));
            return;
        }
        setReview({ account: account.id, name: account.name, fields: f, direction, fill,
            qty, price, fees: fees ?? 0, cents, out, reinvestment: !sell && reinvestment });
        setConfirm(true);
    };
    const save = async () => {
        if (!review || busy || !confirm || account?.id !== review.account) return;
        setBusy(true);
        const fields = review.fields;
        const common = { account: review.account, date: fields.date, symbol: fields.symbol.trim(), note: fields.note.trim() };
        try {
            const r = review.fill
                ? await addManualFill({ ...common, qty: review.qty, price: review.price, fees: fields.fees, reinvestment: review.reinvestment })
                : await addManualCashFlow({ ...common, type: fields.type, amount: (review.out ? '-' : '') + fields.amount.trim() });
            if (!r.ok) return toast.error(t(`errors.${r.error}`));
            drafts?.delete(account.id);
            toast.success(t('entryAdded'));
            setF({ ...f, qty: '', price: '', fees: '', amount: '', note: '' });
            setReinvestment(false);
            router.refresh();
        } catch {
            toast.error(t('errors.failed'));
        } finally {
            setBusy(false);
            setConfirm(false);
        }
    };
    const chip = (label: string, active: boolean, click: () => void) =>
        <button type="button" className={`btn btn-ghost h-8 ${active ? 'is-on' : ''}`} aria-pressed={active} onClick={click}>{label}</button>;

    return (
        <form onSubmit={check} className="grid gap-3 p-4 text-[13px]">
            <div className="profile-row justify-between">
                <div className="profile-row">{chip(t('kindFill'), fill, () => setKind('fill'))}{chip(t('kindCashFlow'), !fill, () => setKind('cash_flow'))}</div>
                <div className="profile-row">{fill ? <>
                    {chip(t('buy'), !sell, () => setSell(false))}{chip(t('sell'), sell, () => { setSell(true); setReinvestment(false); })}
                </> : <>{chip(ui('in'), !out, () => setOut(false))}{chip(ui('out'), out, () => setOut(true))}</>}</div>
            </div>
            <div className="profile-fields">
                <label>{t('date')}<Input type="date" max={nowInNewYork().date} value={f.date} onChange={set('date')} required /></label>
                <label>{t('symbol')}{!fill && ui('optional')}<Input maxLength={10} value={f.symbol} onChange={e => setF({ ...f, symbol: e.target.value.toUpperCase() })} required={fill} /></label>
            </div>
            {fill ? <div className="profile-fields sm:grid-cols-3">
                <label>{t('shares')}<Input inputMode="decimal" value={f.qty} onChange={set('qty')} required /></label>
                <label>{t('price')} (USD)<Input inputMode="decimal" value={f.price} onChange={set('price')} required /></label>
                <label>{t('fees')} (USD)<Input inputMode="decimal" placeholder="0.00" value={f.fees} onChange={set('fees')} /></label>
            </div> : <div className="profile-fields">
                <label>{ui('flowType')}<select className="profile-select" value={f.type} onChange={set('type')}>
                    {CASH_FLOW_TYPES.map(type => <option key={type} value={type}>{type === 'deposit' && out ? ui('withdraw') : t(`types.${type}`)}</option>)}
                </select></label>
                <label>{t('amount')} (USD)<Input inputMode="decimal" value={f.amount} onChange={set('amount')} required /></label>
            </div>}
            <label className="grid gap-1">{fill && sell ? ui('sellReason') : ui('note')}
                <Input value={f.note} maxLength={500} required={fill && sell} onChange={set('note')} />
            </label>
            {fill && !sell && <label className="flex items-center gap-2"><input type="checkbox" checked={reinvestment} onChange={e => setReinvestment(e.target.checked)} />{t('reinvestment')}</label>}
            <div className="profile-row justify-between border-t border-border pt-3">
                <span className="text-faint">{ui('target', { name: account?.name ?? '—' })}{validAmount && ` · ${formatCents(cents)}`}</span>
                <button type="submit" className="btn btn-primary h-9" disabled={busy || !account}>{t('addEntry')}</button>
            </div>
            <Dialog open={confirm} onOpenChange={v => { if (!busy) setConfirm(v); }}>
                {review && <DialogContent>
                    <DialogTitle>{ui('confirmEntry')}</DialogTitle>
                    <DialogDescription>{review.name} · {review.fields.date} · {review.direction} {review.fields.symbol}</DialogDescription>
                    <div className="grid gap-2 text-sm break-words">
                        {review.fill ? <><p>{Math.abs(review.qty)} × {review.price} USD · {t('fees')} {formatCents(review.fees)}</p>
                            {review.reinvestment && <p>{t('reinvestment')}</p>}</> :
                            <p>{review.out && review.fields.type === 'deposit' ? ui('withdraw') : t(`types.${review.fields.type as typeof CASH_FLOW_TYPES[number]}`)}</p>}
                        {review.fields.note && <p>{review.fields.note}</p>}
                        <b>{ui('cashDelta')} {formatCents(review.cents)}</b>
                    </div>
                    <div className="flex justify-end gap-2">
                        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setConfirm(false)}>{ui('back')}</button>
                        <button type="button" className="btn btn-primary" data-testid="confirm-manual-entry" disabled={busy || !confirm} onClick={save}>{ui('confirmEntry')}</button>
                    </div>
                </DialogContent>}
            </Dialog>
        </form>
    );
}
