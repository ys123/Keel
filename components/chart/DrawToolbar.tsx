'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Magnet, Minus, Ruler, MousePointer2, MoveUpRight, RectangleHorizontal, Rows3, SeparatorVertical, Slash, Trash2, Type, type LucideIcon } from 'lucide-react';
import InfoTip from '@/components/ui/info-tip';
import { DRAW_TOOLS, type DrawTool } from '@/lib/chart/drawings';
import { cn } from '@/lib/utils';

const ICONS: Record<DrawTool, LucideIcon> = {
    select: MousePointer2, trend: Slash, ray: MoveUpRight, hline: Minus, vline: SeparatorVertical, rect: RectangleHorizontal, fib: Rows3, text: Type, measure: Ruler,
};

type Props = {
    tool: DrawTool;
    onTool: (t: DrawTool) => void;
    magnet: boolean;
    onMagnet: (on: boolean) => void;
    symbol: string;
    count: number;
    onClear: () => void;
};

// R70 (mockup 7): the drawing tools in a column at the chart's left. "Clear all" asks again before it clears.
export default function DrawToolbar({ tool, onTool, magnet, onMagnet, symbol, count, onClear }: Props) {
    const t = useTranslations('Watch.draw');
    const [confirm, setConfirm] = useState(false);
    return (
        <div className="relative flex flex-col items-center gap-0.5 rounded-md border border-line p-0.5" role="toolbar" aria-orientation="vertical" aria-label={t('toolbar')} data-draw-toolbar>
            {DRAW_TOOLS.map((k) => {
                const Icon = ICONS[k];
                return (
                    <button key={k} type="button" onClick={() => onTool(k)} aria-pressed={tool === k} aria-label={t(`tools.${k}`)} title={t(`tools.${k}`)} data-tool={k}
                        className={cn('btn size-7 p-0', tool === k ? 'btn-primary' : 'btn-ghost')}>
                        <Icon className="size-3.5" aria-hidden />
                    </button>
                );
            })}
            <span className="my-0.5 h-px w-5 bg-line" aria-hidden />
            <button type="button" onClick={() => onMagnet(!magnet)} aria-pressed={magnet} aria-label={t('magnet')} title={t('magnet')} data-magnet
                className={cn('btn size-7 p-0', magnet ? 'btn-primary' : 'btn-ghost')}>
                <Magnet className="size-3.5" aria-hidden />
            </button>
            <button type="button" onClick={() => setConfirm(true)} disabled={count === 0} aria-label={t('clear')} title={t('clear')} data-draw-clear className="btn btn-ghost size-7 p-0">
                <Trash2 className="size-3.5" aria-hidden />
            </button>
            <InfoTip label={t('toolbar')} guide="watch-drawings" side="right">{t('info')} {t('magnetInfo')}</InfoTip>
            {confirm && (
                <div className="absolute left-full top-0 z-30 ms-1 flex w-56 flex-col gap-2 rounded-md border border-line bg-card p-2.5 text-[12.5px] shadow" role="alertdialog" data-clear-confirm>
                    <p>{t('clearConfirm', { symbol, n: count })}</p>
                    <div className="flex justify-end gap-1.5">
                        <button type="button" className="btn btn-ghost h-7 px-2" onClick={() => setConfirm(false)}>{t('clearNo')}</button>
                        <button type="button" className="btn btn-primary h-7 px-2" data-clear-yes onClick={() => { setConfirm(false); onClear(); }}>{t('clearYes')}</button>
                    </div>
                </div>
            )}
        </div>
    );
}
