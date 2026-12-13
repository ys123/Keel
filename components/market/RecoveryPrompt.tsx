'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { answerWatchRecovery } from '@/lib/actions/behavior.actions';
import { markWatchRecoveryAsked } from '@/lib/background/client';

// R30: shown once per trigger of the fixed rule in lib/watch.ts. "Yes" puts /market and the watch view under focus mode.
export default function RecoveryPrompt() {
    const t = useTranslations('Market.prompt');
    const router = useRouter();
    const [open, setOpen] = useState(true);
    const [pending, start] = useTransition();
    useEffect(() => { void markWatchRecoveryAsked(); }, []);
    if (!open) return null;
    const answer = (hide: boolean) => start(async () => {
        await answerWatchRecovery(hide).catch(() => undefined);
        setOpen(false);
        if (hide) router.refresh();
    });
    return (
        <div className="card flex flex-wrap items-center justify-between gap-3 p-4 text-[13px]" role="dialog" aria-live="polite" data-recovery-prompt>
            <p>{t('text')}</p>
            <div className="flex gap-2">
                <button type="button" className="btn btn-primary h-8 px-3" disabled={pending} onClick={() => answer(true)}>{t('yes')}</button>
                <button type="button" className="btn btn-ghost h-8 px-3" disabled={pending} onClick={() => answer(false)}>{t('no')}</button>
            </div>
        </div>
    );
}
