// Fire-and-forget events from the browser (page views, view switches). Never a server action: a server action goes
// through the App Router's queue and, started next to a navigation, can leave that navigation hanging (2026-12-13).
// __tests__/no-action-beside-navigation.test.ts keeps it that way.
export const BEHAVIOR_EVENT_URL = '/api/behavior/event';

export type BehaviorBeacon = { type: 'page_view'; path: string } | { type: 'view_switch'; symbol: string; to: string };

export function sendBehavior(event: BehaviorBeacon): void {
    if (typeof window === 'undefined') return;
    const body = JSON.stringify(event);
    try {
        if (navigator.sendBeacon?.(BEHAVIOR_EVENT_URL, new Blob([body], { type: 'application/json' }))) return;
    } catch { /* fall back to fetch */ }
    void fetch(BEHAVIOR_EVENT_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {});
}
