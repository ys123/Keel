'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { recordOverviewExpand } from '@/lib/actions/overview.actions';
import WatchSessionBeacon from '@/components/chart/WatchSessionBeacon';

function VisibleHoldings({ children }: { children: ReactNode }) {
    const ref = useRef<HTMLDivElement>(null);
    const [visible, setVisible] = useState(false);
    useEffect(() => {
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting && entry.intersectionRatio > 0), { threshold: [0, .001] });
        observer.observe(ref.current!);
        return () => observer.disconnect();
    }, []);
    return <div ref={ref}>
        {children}
        {visible && <WatchSessionBeacon path="/dashboard" mode="overview" />}
    </div>;
}

export default function HoldingGate({ today, hidden, defer, children }: {
    today: string; hidden: boolean; defer: boolean; children: ReactNode;
}) {
    const t = useTranslations('Dashboard');
    const focus = useTranslations('FocusMode');
    const [opened, setOpened] = useState('');
    if (hidden) return <p className="card p-4 text-sm text-faint" data-focus>{focus('notice')}</p>;
    if (defer && opened !== today) return <div className="card flex flex-wrap items-center justify-between gap-2 p-4 text-sm" data-deferred>
        {t('buyDay')}
        <button className="btn btn-ghost" onClick={() => {
            setOpened(today);
            void recordOverviewExpand().catch(() => {});
        }}>{t('expand')}</button>
    </div>;
    return <VisibleHoldings>{children}</VisibleHoldings>;
}
