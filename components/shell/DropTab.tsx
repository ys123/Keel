'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { DROP_TAB_EVENT } from '@/components/shell/TabBar';

/** Rendered by a not-found page: the tab bar forgets this path (test report BUG-14). */
export default function DropTab() {
    const pathname = usePathname();
    useEffect(() => { window.dispatchEvent(new CustomEvent(DROP_TAB_EVENT, { detail: pathname })); }, [pathname]);
    return null;
}
