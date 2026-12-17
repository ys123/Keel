'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { WatchLayout } from '@/lib/chart/watch-layout';
import { saveWatchLayout } from '@/lib/background/client';

export const SAVE_DEBOUNCE_MS = 500;

/**
 * R68: the watch page's state, saved to user_prefs.watchLayout 500 ms after the last change, through /api/background
 * (never an automatic server action: lib/background/registry.ts). persist = false (R80: a link that carries its own
 * view) changes the page without touching the saved default.
 */
export function useWatchLayout(initial: WatchLayout, opts: { persist?: boolean; save?: (l: WatchLayout) => Promise<unknown> } = {}) {
    const [layout, setLayout] = useState<WatchLayout>(initial);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pending = useRef<WatchLayout | null>(null);
    const persist = opts.persist !== false;
    const save = opts.save ?? saveWatchLayout;
    const saveRef = useRef(save);
    saveRef.current = save;

    const flush = useCallback(() => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
        const next = pending.current;
        pending.current = null;
        if (next) void saveRef.current(next).catch(() => {});
    }, []);

    const update = useCallback((patch: Partial<WatchLayout> | ((l: WatchLayout) => Partial<WatchLayout>)) => {
        setLayout((cur) => {
            const next = { ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) };
            if (persist) {
                pending.current = next;
                if (timer.current) clearTimeout(timer.current);
                timer.current = setTimeout(flush, SAVE_DEBOUNCE_MS);
            }
            return next;
        });
    }, [persist, flush]);

    // A change made just before leaving the page is still saved
    useEffect(() => () => flush(), [flush]);
    return [layout, update] as const;
}
