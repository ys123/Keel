'use client';

import { useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { setSecContactEmail } from '@/lib/actions/events.actions';

// SEC contact email (R6): SEC asks automated EDGAR clients to name a contact in User-Agent. Kept per user on the
// server; without it the event agent makes no SEC requests.
export default function SecEmailCard({ initial }: { initial: string }) {
    const t = useTranslations('SecEmail');
    const ui = useTranslations('ProfileUI');
    const [saved, setSaved] = useState(initial);
    const [value, setValue] = useState(initial);
    const [pending, start] = useTransition();
    const save = () => start(async () => {
        try {
            const res = await setSecContactEmail(value);
            if (res.ok) { setSaved(value.trim()); toast.success(value.trim() ? t('saved') : t('cleared')); }
            else toast.error(t('invalid'));
        } catch {
            toast.error(t('failed'));
        }
    });
    return (
        <form className="flex flex-col gap-2 p-4 text-[13px]" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <div className="flex gap-2">
                <input type="email" className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2" value={value} onChange={(e) => setValue(e.target.value)} placeholder={t('placeholder')} aria-label={t('label')} autoComplete="email" />
                {value && <button type="button" className="profile-link" disabled={pending} onClick={() => setValue('')}>{ui('clear')}</button>}
                <button type="submit" className="btn btn-primary h-8" disabled={pending || value.trim() === saved}>{t('save')}</button>
            </div>
            <p className="text-faint">{ui('secHint')}</p>
        </form>
    );
}
