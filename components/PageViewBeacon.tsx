'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { recordOpeningTrial } from '@/lib/actions/shadow.actions';
import { sendBehavior } from '@/lib/beacon';

// Records each signed-in page load on our own server (behavior_events), for the review page. No third party.
export default function PageViewBeacon() {
    const pathname = usePathname();
    // A beacon, not a server action: see lib/beacon.ts
    useEffect(() => { if (pathname) sendBehavior({ type: 'page_view', path: pathname }); }, [pathname]);
    useEffect(() => {
        let attempted = '';
        const check = () => {
            const ny = nowInNewYork();
            if (ny.minutes !== 8 * 60 || attempted === ny.date) return;
            attempted = ny.date;
            void recordOpeningTrial().catch(() => { attempted = ''; });
        };
        check();
        const timer = setInterval(check, 30_000);
        return () => clearInterval(timer);
    }, []);
    return null;
}
