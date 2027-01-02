'use client';

import { useEffect, useRef } from 'react';
import { toast } from '@/lib/toast';
import { useTranslations } from 'next-intl';
import { BACKGROUND_ERROR_EVENT, type BackgroundErrorDetail } from '@/lib/background/client';

// Test report BUG-11: when /api/background fails, pages fell back to "no results", "—" or default rules and nothing
// said the system was at fault. Every failed call (lib/background/client.ts) fires an event; this shows one toast
// with the status, at most once a minute per status, so a page with ten failing reads doesn't stack ten toasts.
const QUIET_MS = 60_000;

export default function BackgroundErrorNotice() {
    const t = useTranslations('BackgroundError');
    const shown = useRef(new Map<number, number>());
    useEffect(() => {
        const onError = (e: Event) => {
            const { status } = (e as CustomEvent<BackgroundErrorDetail>).detail ?? { status: 0 };
            const now = Date.now();
            if (now - (shown.current.get(status) ?? 0) < QUIET_MS) return;
            shown.current.set(status, now);
            const message = status === 401 ? t('signedOut') : status === 0 ? t('network') : t('failed', { status });
            toast.error(message, { id: `background-error-${status}`, duration: 8000 });
        };
        window.addEventListener(BACKGROUND_ERROR_EVENT, onError);
        return () => window.removeEventListener(BACKGROUND_ERROR_EVENT, onError);
    }, [t]);
    return null;
}
