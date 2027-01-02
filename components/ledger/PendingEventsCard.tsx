'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { decideEvent } from '@/lib/actions/events.actions';
import type { EventCandidate } from '@/lib/events/types';

// Pending events (T12/R6): each proposal with its original sentence and link. Nothing reaches the events calendar
// until the user confirms it here.
export default function PendingEventsCard({ events }: { events: EventCandidate[] }) {
    const t = useTranslations('PendingEvents');
    const router = useRouter();
    const [pending, start] = useTransition();
    const [busy, setBusy] = useState<string | null>(null);
    const decide = (id: string, decision: 'confirm' | 'reject') => start(async () => {
        setBusy(id);
        try {
            const { ok } = await decideEvent(id, decision);
            if (ok) toast.success(decision === 'confirm' ? t('confirmed') : t('rejected'));
            else toast.error(t('failed'));
            router.refresh();
        } catch {
            toast.error(t('failed'));
        } finally {
            setBusy(null);
        }
    });
    if (!events.length) return <p className="p-4 text-[13px] text-faint">{t('none')}</p>;
    return (
        <ul className="row-list text-[13px]">
            {events.map((e) => (
                <li key={e.id} className="flex flex-col gap-2 px-3.5 py-3">
                    <div className="flex items-baseline justify-between gap-3">
                        <span className="font-semibold">{e.symbol} · {t(`types.${e.type}`)}</span>
                        <span className="num text-faint">{e.date}</span>
                    </div>
                    <blockquote className="border-s-2 ps-2 text-faint">“{e.quote}”</blockquote>
                    <div className="flex items-center justify-between gap-3">
                        <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-[12px] underline underline-offset-2">{t('source')}</a>
                        <span className="flex gap-2">
                            <button type="button" className="btn btn-ghost h-8" disabled={pending && busy === e.id} onClick={() => decide(e.id, 'reject')}>{t('reject')}</button>
                            <button type="button" className="btn btn-primary h-8" disabled={pending && busy === e.id} onClick={() => decide(e.id, 'confirm')}>{t('confirm')}</button>
                        </span>
                    </div>
                </li>
            ))}
        </ul>
    );
}
