'use client';

import { createContext, useContext, useOptimistic, type ReactNode } from 'react';
import { useSwitchNavigation } from '@/hooks/useSwitchNavigation';
import { cn } from '@/lib/utils';

// R65: switching lists only changes ?list=, which re-renders the page on the server. Without this the old page stays
// on screen with no sign anything happened. The clicked tab is selected at once (useOptimistic), the table below dims
// and says aria-busy until the new list arrives. It stays clickable (2026-12-13: a locked table read as "doesn't respond").
type Switch = { activeId: string | null; pending: boolean; select: (id: string | null) => void };
const Ctx = createContext<Switch | null>(null);

export function ListSwitchProvider({ activeId, children }: { activeId: string | null; children: ReactNode }) {
    const { pending, go } = useSwitchNavigation();
    const [optimistic, setOptimistic] = useOptimistic(activeId);
    const select = (id: string | null) => {
        if (id === optimistic) return;
        go(id ? `/watchlist?list=${encodeURIComponent(id)}` : '/watchlist', () => setOptimistic(id));
    };
    return <Ctx.Provider value={{ activeId: optimistic, pending, select }}>{children}</Ctx.Provider>;
}

export function useListSwitch(fallbackId: string | null): Switch {
    return useContext(Ctx) ?? { activeId: fallbackId, pending: false, select: () => {} };
}

export function ListSwitchBody({ children }: { children: ReactNode }) {
    const { pending } = useListSwitch(null);
    return (
        <div aria-busy={pending || undefined} data-testid="list-body" className={cn('transition-opacity', pending && 'opacity-60')}>
            {children}
        </div>
    );
}
