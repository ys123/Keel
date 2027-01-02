'use client';

import { useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { setWatchlistNote } from '@/lib/actions/watchlist.actions';
import { MAX_NOTE } from '@/lib/watchlist-note';

// R21: one line under the symbol, "why I want to buy it", stored on the server with the starred row, so it is
// the same in every browser. Click to write; Enter or leaving the field saves; Escape cancels.
export default function WhyNote({ symbol, initial }: { symbol: string; initial?: string }) {
    const t = useTranslations('WhyNote');
    const [note, setNote] = useState(initial ?? '');
    const [draft, setDraft] = useState<string | null>(null);
    const [pending, start] = useTransition();

    const save = () => {
        if (draft === null) return;
        const next = draft;
        setDraft(null);
        if (next.trim() === note) return;
        start(async () => {
            const res = await setWatchlistNote(symbol, next).catch(() => null);
            if (!res?.ok) return void toast.error(t('saveFailed'));
            setNote(res.note);
        });
    };

    if (draft !== null) {
        return (
            <input
                autoFocus
                maxLength={MAX_NOTE}
                value={draft}
                aria-label={t('label', { symbol })}
                placeholder={t('placeholder')}
                className="mt-1 h-7 w-full min-w-40 rounded-md border border-input bg-transparent px-2 text-[12.5px]"
                onChange={(e) => setDraft(e.target.value)}
                onBlur={save}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); save(); }
                    if (e.key === 'Escape') setDraft(null);
                }}
            />
        );
    }
    return (
        <button
            type="button"
            disabled={pending}
            onClick={() => setDraft(note)}
            title={t('label', { symbol })}
            className="mt-0.5 block max-w-56 truncate text-start text-[12px] text-faint hover:text-foreground"
        >
            {note || t('add')}
        </button>
    );
}
