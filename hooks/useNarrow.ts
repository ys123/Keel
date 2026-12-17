'use client';

import { useEffect, useState } from 'react';

/** Under this width the watch page switches to its narrow layout (R73 grid 2×2, R80 bottom sheets, drawing button). */
export const NARROW_PX = 900;

/** Whether the window is narrower than NARROW_PX (false on the server and until mounted). */
export function useNarrow(px = NARROW_PX): boolean {
    const [narrow, setNarrow] = useState(false);
    useEffect(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return;
        const mq = window.matchMedia(`(max-width: ${px - 1}px)`);
        const on = () => setNarrow(mq.matches);
        on();
        mq.addEventListener?.('change', on);
        return () => mq.removeEventListener?.('change', on);
    }, [px]);
    return narrow;
}
