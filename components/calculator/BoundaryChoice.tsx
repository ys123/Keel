'use client';

import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import type { BoundaryChoice as Choice } from '@/lib/boundary';

// R17: the boundary week's one line and two buttons. The user decides by hand; this shows the two dates and the
// planned amounts only. It takes no price, change or indicator and never suggests one choice over the other; "split"
// is the default.
export default function BoundaryChoice({ last, d1, lastLabel, d1Label, detail, choice, locked, lockAt, busy, onChoose }: {
    last: string;      // formatted dates
    d1: string;
    lastLabel: string; // "December's last buy $500"
    d1Label: string;   // "January's first buy $500"
    detail?: string;   // G6 C3: once the last buy is placed, its frozen budget / reserve / paid, expanded
    choice: Choice;
    locked: boolean;
    lockAt: string;    // when it locks, formatted
    busy: boolean;
    onChoose: (c: Choice) => void;
}) {
    const t = useTranslations('Boundary');
    return (
        <div className="card flex flex-col gap-2 p-3.5 text-[13px]" data-testid="boundary-choice">
            <p>{t('line', { last, lastLabel, d1, d1Label })}</p>
            {detail && <p className="text-[12px] text-faint" data-boundary-detail>{detail}</p>}
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('label')}>
                <button type="button" role="radio" aria-checked={choice === 'split'} disabled={locked || busy}
                    className={cn('btn btn-ghost h-8', choice === 'split' && 'is-on')} onClick={() => onChoose('split')}>{t('split')}</button>
                <button type="button" role="radio" aria-checked={choice === 'merge'} disabled={locked || busy}
                    className={cn('btn btn-ghost h-8', choice === 'merge' && 'is-on')} onClick={() => onChoose('merge')}>{t('merge', { d1 })}</button>
            </div>
            <p className="text-[12px] text-faint">
                {choice === 'merge' ? t('mergedNote', { last, d1 }) : t('splitNote')} {locked ? t('locked', { last }) : t('until', { time: lockAt })}
            </p>
        </div>
    );
}
