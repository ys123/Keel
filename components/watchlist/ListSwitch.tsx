'use client';

import { createContext, useContext, useOptimistic, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { cn } from '@/lib/utils';

// R65: switching lists only changes ?list=, which re-renders the page on the server. Without this the old page stays
// on screen with no sign anything happened. The clicked tab is selected at once (useOptimistic), the table below dims
// and says aria-busy until the new list arrives.
type Switch = { activeId: string | null; pending: boolean; select: (id: string | null) => void };
const Ctx = createContext<Switch | null>(null);

export function ListSwitchProvider({ activeId, children }: { activeId: string | null; children: ReactNode }) {
    const router = useRouter();
    const [pending, start] = useTransition();
    const [optimistic, setOptimistic] = useOptimistic(activeId);
    const select = (id: string | null) => {
        if (id === optimistic) return;
        // Next keeps the transition pending until the new page has rendered; awaiting also covers a push that returns a promise
        start(async () => {
            setOptimistic(id);
            await router.push(id ? `/watchlist?list=${encodeURIComponent(id)}` : '/watchlist', { scroll: false });
        });
    };
    return <Ctx.Provider value={{ activeId: optimistic, pending, select }}>{children}</Ctx.Provider>;
}

export function useListSwitch(fallbackId: string | null): Switch {
    return useContext(Ctx) ?? { activeId: fallbackId, pending: false, select: () => {} };
}

export function ListSwitchBody({ children }: { children: ReactNode }) {
    const { pending } = useListSwitch(null);
    return (
        <div aria-busy={pending || undefined} data-testid="list-body" className={cn('transition-opacity', pending && 'pointer-events-none opacity-50')}>
            {children}
        </div>
    );
}
