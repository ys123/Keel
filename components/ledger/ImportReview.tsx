'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { confirmImportReview, reviewSchwabTrades, type LedgerView } from '@/lib/actions/ledger.actions';

export default function ImportReview({ account, name, items }: {
    account: string; name: string; items: { id: string; date: string; ref: string; through?: string }[];
}) {
    const t = useTranslations('LedgerPage');
    const router = useRouter();
    const [selected, select] = useState('');
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    async function confirm() {
        setBusy(true);
        try {
            const ok = await confirmImportReview(account, selected);
            setFailed(!ok);
            if (ok) { select(''); router.refresh(); }
        } catch { setFailed(true); }
        finally { setBusy(false); }
    }
    return (
        <div className="my-2 rounded border border-line p-3">
            <p>{t('verifyReview', { name })}</p>
            {items.map(i => (
                <label key={i.id} className="flex items-center gap-2 py-2">
                    <input type="checkbox" disabled={busy} checked={selected === i.id} onChange={e => select(e.target.checked ? i.id : '')} />
                    {i.through && t('tradeAmount', { date: i.through })} {t('verifyOne', { date: i.date, ref: i.ref })}
                </label>
            ))}
            <button type="button" className="btn btn-ghost" disabled={busy || !selected} onClick={confirm}>{t('verifyApply')}</button>
            {failed && <p role="alert" className="text-warn">{t('verifyFailed')}</p>}
        </div>
    );
}

export function TradeReview({ account, name, review }: {
    account: string; name: string; review: NonNullable<LedgerView['tradeReview']>;
}) {
    const t = useTranslations('LedgerPage');
    const router = useRouter();
    const [values, select] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);
    const [error, fail] = useState(false);
    const money = (n: number) => (n / 100).toFixed(2);
    async function reviewTrades() {
        setBusy(true);
        try {
            const ok = await reviewSchwabTrades(account, review.version,
                review.rows.map(r => ({ id: r.id, replacement: values[r.id] })));
            fail(!ok);
            if (ok) router.refresh();
        } catch { fail(true); }
        finally { setBusy(false); }
    }
    return <section className="my-2 rounded border border-line p-3">
        <p className="text-warn">{t('tradeIssues', { name, count: review.rows.length })}</p>
        {review.rows.map(r => <label key={r.id} className="my-2 flex flex-col gap-1">
            <span>{r.date} · {r.symbol} · {r.qty} × {r.price} · USD {money(r.amount)}</span>
            <select className="max-w-full bg-surface p-2" disabled={busy} value={values[r.id] ?? ''}
                onChange={e => select({ ...values, [r.id]: e.target.value })}>
                <option value="">{t('tradeChoose')}</option>
                <option value="retain">{t('tradeRetain')}</option>
                {r.candidates.map(c => <option key={c.id} value={c.id}>
                    {t('tradeReplace')} · {c.qty} × {c.price} · USD {money(c.amount)} · {c.id.slice(-6)}
                </option>)}
            </select>
        </label>)}
        <button type="button" className="btn btn-ghost" disabled={busy || review.rows.some(r => !values[r.id])}
            onClick={reviewTrades}>{t('verifyApply')}</button>
        {error && <p role="alert" className="text-warn">{t('verifyFailed')}</p>}
    </section>;
}
