'use client';

import { useEffect } from 'react';
import { sessionSeconds, type SessionMode } from '@/lib/watch';

export const WATCH_SESSION_URL = '/api/behavior/watch-session';

/** Starts a stretch of watching now; stop() returns the beacon body (or null when too short to count). R68: the body
 *  says which mode the stretch was in and whether the chart was full screen. */
export function watchClock(path: string, now: () => number = Date.now, mode: SessionMode = 'compare', fullscreen = false) {
    let started: number | null = now();
    return {
        start() { if (started === null) started = now(); },
        stop(): string | null {
            if (started === null) return null;
            const seconds = sessionSeconds(started, now());
            const body = seconds === null ? null : JSON.stringify({ path, startedAt: started, seconds, mode, fullscreen });
            started = null;
            return body;
        },
    };
}

export function sendWatchSession(body: string | null) {
    if (body && typeof navigator !== 'undefined' && navigator.sendBeacon) {
        navigator.sendBeacon(WATCH_SESSION_URL, new Blob([body], { type: 'application/json' }));
    }
}

// R30: time on /market or a watch view, for the review page (behavior_events watch_session). A stretch ends when the
// tab goes to the background or the page is left; coming back starts a new one. R68: switching the mode or going in or
// out of full screen also ends the stretch and starts a new one, so the review page can count minutes per mode. Sent
// with sendBeacon so it survives the page closing. First-party only; renders nothing.
export default function WatchSessionBeacon({ path, mode = 'compare', fullscreen = false }: { path: string; mode?: SessionMode; fullscreen?: boolean }) {
    useEffect(() => {
        const clock = watchClock(path, Date.now, mode, fullscreen);
        // An already-backgrounded tab must not start a new visible stretch.
        if (document.visibilityState === 'hidden') clock.stop();
        const send = () => sendWatchSession(clock.stop());
        const onVisibility = () => (document.visibilityState === 'hidden' ? send() : clock.start());
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('pagehide', send);
        return () => {
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('pagehide', send);
            send();
        };
    }, [path, mode, fullscreen]);
    return null;
}
