'use client';

import { useTranslations } from 'next-intl';
import { Keyboard } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SHORTCUTS, SHORTCUT_GROUPS, type ShortcutAction } from '@/lib/chart/shortcuts';

/** The i18n key of an action's line in the sheet (one line for the four mode keys). */
const lineKey = (a: ShortcutAction) => a.replace(':', '_') as 'help';

// R80: every keyboard shortcut of the watch page, grouped, built from lib/chart/shortcuts.ts (B304). Opens from the
// keyboard button at the toolbar's end or with "?".
export default function ShortcutSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
    const t = useTranslations('Watch.shortcuts');
    return (
        <Popover open={open} onOpenChange={onOpenChange}>
            <PopoverTrigger asChild>
                <button type="button" className="btn btn-ghost h-7 border border-line px-2" aria-label={t('button')} title={`${t('button')} (?)`} data-shortcuts-button>
                    <Keyboard className="size-3.5" aria-hidden />
                </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-[min(92vw,380px)] p-3 text-[12px]" data-shortcuts-sheet>
                <p className="mb-2 text-[13px] font-semibold">{t('title')}</p>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
                    {SHORTCUT_GROUPS.map((g) => (
                        <div key={g} className="contents" data-shortcut-group={g}>
                            <dt className="col-span-2 mt-1 font-semibold text-muted-foreground first:mt-0">{t(`groups.${g}`)}</dt>
                            {SHORTCUTS.filter((s) => s.group === g).map((s) => (
                                <div key={s.action} className="contents" data-shortcut={s.action}>
                                    <dd><kbd className="rounded border border-line-strong px-1.5 py-0.5 font-mono text-[11px]">{s.label}</kbd></dd>
                                    <dd className="text-popover-foreground">{t(`actions.${lineKey(s.action)}`)}</dd>
                                </div>
                            ))}
                        </div>
                    ))}
                </dl>
                <p className="mt-2 text-[11px] text-muted-foreground">{t('typing')}</p>
            </PopoverContent>
        </Popover>
    );
}
