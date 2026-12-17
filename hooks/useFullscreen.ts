'use client';

import { useCallback, useEffect, useState, type RefObject } from 'react';

/**
 * R68: the chart panel full screen. The browser's Fullscreen API where there is one (element.requestFullscreen());
 * elsewhere (iOS Safari on iPhone) a fixed overlay that covers the viewport. Esc or the button leaves either.
 */
export function useFullscreen(ref: RefObject<HTMLElement | null>) {
    const [native, setNative] = useState(false);
    const [overlay, setOverlay] = useState(false);

    useEffect(() => {
        const onChange = () => setNative(!!document.fullscreenElement && document.fullscreenElement === ref.current);
        document.addEventListener('fullscreenchange', onChange);
        return () => document.removeEventListener('fullscreenchange', onChange);
    }, [ref]);

    useEffect(() => {
        if (!overlay) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOverlay(false); };
        window.addEventListener('keydown', onKey);
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
    }, [overlay]);

    const enter = useCallback(async () => {
        const el = ref.current;
        if (!el) return;
        if (typeof el.requestFullscreen === 'function' && document.fullscreenEnabled !== false) {
            try {
                await el.requestFullscreen();
                return;
            } catch { /* refused (no user gesture, iframe): the overlay instead */ }
        }
        setOverlay(true);
    }, [ref]);

    const exit = useCallback(async () => {
        if (overlay) setOverlay(false);
        if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    }, [overlay]);

    const full = native || overlay;
    const toggle = useCallback(() => (full ? exit() : enter()), [full, enter, exit]);
    return { full, overlay, enter, exit, toggle };
}
