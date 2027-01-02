'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { saveMarketClosures } from '@/lib/actions/market-closures.actions';

// R66: extra closed days (a temporary NYSE closure), moved here from the order card. Holidays follow NYSE's rules
// on their own; a day added here moves that week's buy to the next trading day on /plan, the Overview, the month
// calendar and the reviews (they all read the same list, R15).
export default function MarketClosuresCard({ initial }: { initial: string[] }) {
    const t = useTranslations('MarketClosures');
    const router = useRouter();
    const [days, setDays] = useState(initial);
    const [input, setInput] = useState('');
    const [pending, start] = useTransition();
    const save = (next: string[]) => start(async () => {
        const before = days;
        setDays(next);
        const res = await saveMarketClosures(next).catch(() => null);
        if (!res?.ok) {
            setDays(before);
            return void toast.error(res && !res.ok ? t('rateLimited') : t('failed'));
        }
        setDays(res.closed);
        toast.success(t('saved'));
        router.refresh();
    });
    return (
        <div className="flex flex-col gap-2 p-4 text-[13px]" data-testid="market-closures">
            <div className="flex flex-wrap items-center gap-1.5">
                {days.length === 0 && <span className="text-faint">{t('none')}</span>}
                {days.map((d) => (
                    <button key={d} type="button" className="pill" disabled={pending} onClick={() => save(days.filter((x) => x !== d))} title={t('remove')} aria-label={`${t('remove')} ${d}`}>{d} ×</button>
                ))}
            </div>
            <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (input) { save([...new Set([...days, input])].sort()); setInput(''); } }}>
                <input type="date" aria-label={t('title')} className="h-8 rounded-md border border-input bg-transparent px-2" value={input} onChange={(e) => setInput(e.target.value)} />
                <button type="submit" className="btn btn-ghost h-8" disabled={!input || pending}>{t('add')}</button>
            </form>
        </div>
    );
}
