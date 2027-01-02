'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { setFocusHidesMarket, setFocusMode } from '@/lib/actions/behavior.actions';


// Focus mode (T10): hides live prices on the watchlist and stock pages, leaving the order card. R30: optionally the
// watch page (/market) too.
export default function FocusModeCard({ initial, hidesMarket = false }: { initial: boolean; hidesMarket?: boolean }) {
    const t = useTranslations('FocusMode');
    const ui = useTranslations('ProfileUI');
    const router = useRouter();
    const [on, setOn] = useState(initial);
    const [market, setMarket] = useState(hidesMarket);
    const flipMarket = () => start(async () => {
        const next = !market;
        try {
            await setFocusHidesMarket(next);
            setMarket(next);
            router.refresh();
        } catch {
            toast.error(t('failed'));
        }
    });
    const [pending, start] = useTransition();
    const flip = () => start(async () => {
        const next = !on;
        try {
            await setFocusMode(next);
            setOn(next);
            toast.success(next ? t('turnedOn') : t('turnedOff'));
            router.refresh();
        } catch {
            toast.error(t('failed'));
        }
    });
    return (
        <div className="flex flex-col gap-3 p-4 text-[13px]">
            <div className="flex items-start justify-between gap-4">
                <div><b>{ui('focus')}</b><p className="mt-1 text-faint">{ui('focusNote')}</p></div>
                <button type="button" role="switch" aria-checked={on} aria-label={t('label')} disabled={pending} onClick={flip}
                    className="profile-switch"><span />
                </button>
            </div>
            <div className="flex items-start justify-between gap-4 border-t border-line pt-3">
                <div><b>{t('hidesMarketLabel')}</b><p className="mt-1 text-faint">{ui(on ? 'linked' : 'firstFocus')}</p></div>
                <button type="button" role="switch" aria-checked={market} aria-label={t('hidesMarketLabel')} disabled={pending || !on} onClick={flipMarket}
                    className="profile-switch"><span />
                </button>
            </div>
        </div>
    );
}
