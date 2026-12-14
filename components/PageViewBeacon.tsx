'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { sendBehavior } from '@/lib/beacon';

// Records each signed-in page load on our own server (behavior_events), for the review page. No third party.
export default function PageViewBeacon() {
    const pathname = usePathname();
    // A beacon, not a server action: see lib/beacon.ts
    useEffect(() => { if (pathname) sendBehavior({ type: 'page_view', path: pathname }); }, [pathname]);
    return null;
}
