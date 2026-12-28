'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { confirmImportReview } from '@/lib/actions/ledger.actions';

export default function ImportReview({ account, name, items }: {
    account: string; name: string; items: { id: string; date: string; ref: string }[];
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
                    {t('verifyOne', { date: i.date, ref: i.ref })}
                </label>
            ))}
            <button type="button" className="btn btn-ghost" disabled={busy || !selected} onClick={confirm}>{t('verifyApply')}</button>
            {failed && <p role="alert" className="text-warn">{t('verifyFailed')}</p>}
        </div>
    );
}
