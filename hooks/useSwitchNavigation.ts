'use client';

import { useEffect, useRef, useTransition } from 'react';
import { useRouter } from 'next/navigation';

// In-page switches that change only the query string (?tab=, ?list=, ?view=). Next.js 15.5 sometimes leaves such a
// navigation hanging: the server has answered, the router state already holds the new URL, but React never commits it
// (2026-12-13, about 1 in 5 first clicks after a page load in a real browser; the same click again, or a router
// refresh, gets it through). So a switch that is still pending after RESCUE_MS asks the router to refresh, which
// re-renders the new URL; if even that has not committed after another RESCUE_MS, the browser loads the target page
// outright. On a slow server that only costs one extra render after a navigation that was merely slow.
export const RESCUE_MS = 3000;

export function useSwitchNavigation() {
    const router = useRouter();
    const [pending, start] = useTransition();
    const target = useRef<string | null>(null);
    useEffect(() => {
        if (!pending) return;
        const refresh = window.setTimeout(() => router.refresh(), RESCUE_MS);
        const reload = window.setTimeout(() => { if (target.current) window.location.assign(target.current); }, 2 * RESCUE_MS);
        return () => { window.clearTimeout(refresh); window.clearTimeout(reload); };
    }, [pending, router]);
    /** Navigate to `href` inside a transition; `first` runs inside it too (e.g. an optimistic highlight). */
    const go = (href: string, first?: () => void) => {
        target.current = href;
        start(async () => {
            first?.();
            // Next keeps the transition pending until the new page has rendered; awaiting also covers a push that returns a promise
            await router.push(href, { scroll: false });
        });
    };
    return { pending, go };
}
