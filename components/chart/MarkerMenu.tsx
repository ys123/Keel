'use client';

import { useTranslations } from 'next-intl';
import { Flag } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import InfoTip from '@/components/ui/info-tip';
import { MARKER_KINDS, markerShown, type MarkerToggle } from '@/lib/chart/watch-tools';

// R79: which event markers the chart shows: earnings, ex-dividend, split, confirmed events, 52-week highs and lows,
// your notes. Each a switch, kept in watchLayout.markers.
export default function MarkerMenu({ markers, onChange }: { markers: Record<string, boolean>; onChange: (next: Record<string, boolean>) => void }) {
    const t = useTranslations('Watch.markers');
    const on = MARKER_KINDS.filter((k) => markerShown(markers, k)).length;
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button type="button" className="btn btn-ghost h-6 gap-1 px-1.5 text-[11.5px]" data-markers-button>
                    <Flag className="size-3" aria-hidden />{t('button')} · {on}
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-56 p-2" data-markers-menu>
                <p className="mb-1 flex items-center gap-1 text-[12.5px] font-semibold">{t('title')}<InfoTip label={t('title')} guide="watch-tools">{t('info')}</InfoTip></p>
                <ul className="flex flex-col gap-0.5 text-[12.5px]">
                    {MARKER_KINDS.map((k: MarkerToggle) => (
                        <li key={k}>
                            <label className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-hover">
                                <input type="checkbox" className="size-3.5" checked={markerShown(markers, k)} data-marker-toggle={k}
                                    onChange={(e) => onChange({ ...markers, [k]: e.target.checked })} />
                                {t(`kinds.${k}`)}
                            </label>
                        </li>
                    ))}
                </ul>
            </PopoverContent>
        </Popover>
    );
}
