'use client';

import { useOptimistic } from 'react';
import { useTranslations } from 'next-intl';
import { sendBehavior } from '@/lib/beacon';
import { CHART_VIEWS, type ChartView } from '@/lib/chart/view';
import { cn } from '@/lib/utils';
import { useSwitchNavigation } from '@/hooks/useSwitchNavigation';

// R29: the decision / watch switch on a stock page in the plan (?view=plan / ?view=watch). Each switch is logged for
// the review page. A symbol out of the plan has the watch view only, so it gets a note instead of the switch.
export default function ViewToggle({ symbol, view, inPlan }: { symbol: string; view: ChartView; inPlan: boolean }) {
    const t = useTranslations('Chart');
    const { pending, go } = useSwitchNavigation();
    // The clicked view lights up at once (useOptimistic); the server's view takes over once the navigation commits
    const [shown, setShown] = useOptimistic(view);
    if (!inPlan) return <p className="text-[12px] text-faint" data-view-only="watch">{t('viewWatchOnly')}</p>;
    const base = `/stocks/${encodeURIComponent(symbol)}`;
    return (
        <div className="flex gap-1 text-[12px]" role="group" aria-label={t('viewLabel')} data-view-toggle>
            {CHART_VIEWS.map((v) => (
                <a key={v} href={`${base}?view=${v}`} aria-current={shown === v ? 'page' : undefined} aria-busy={pending || undefined}
                    onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                        e.preventDefault();
                        if (v === shown) return;
                        sendBehavior({ type: 'view_switch', symbol, to: v });
                        go(`${base}?view=${v}`, () => setShown(v));
                    }}
                    className={cn('btn h-7 px-2', shown === v ? 'btn-primary' : 'btn-ghost')}>
                    {v === 'plan' ? t('viewPlan') : t('viewWatch')}
                </a>
            ))}
        </div>
    );
}
