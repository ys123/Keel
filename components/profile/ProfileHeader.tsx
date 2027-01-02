'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Pencil, X } from 'lucide-react';
import { toast } from '@/lib/toast';
import { useTranslations } from 'next-intl';
import { updateProfile } from '@/lib/actions/profile.actions';

// R58: the name card at the top of Profile. A pencil next to the name turns it into an input in place: Enter or Save
// saves, Esc or Cancel puts the old name back. Same rules as the old "details" form (required, at least 2 characters).
// The email can't be changed here. The avatar letter follows the name.
export default function ProfileHeader({ name, email }: { name: string; email: string }) {
    const t = useTranslations('ProfileForm');
    const router = useRouter();
    const [current, setCurrent] = useState(name);
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(name);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const input = useRef<HTMLInputElement>(null);

    useEffect(() => { setCurrent(name); }, [name]);
    useEffect(() => {
        if (!editing) return;
        input.current?.focus();
        input.current?.select();
    }, [editing]);

    const start = () => {
        setDraft(current);
        setError(null);
        setEditing(true);
    };
    const cancel = () => {
        setDraft(current);
        setError(null);
        setEditing(false);
    };
    const save = async () => {
        if (saving) return;
        const next = draft.trim();
        if (!next) return setError(t('nameRequired'));
        if (next.length < 2) return setError(t('nameMinLength'));
        if (next === current) return cancel();
        setSaving(true);
        try {
            const result = await updateProfile({ name: next });
            if (!result.success) {
                setError(result.error ?? t('saveFailed'));
                return;
            }
            setCurrent(next);
            setEditing(false);
            toast.success(t('saved'));
            router.refresh();
        } catch {
            setError(t('saveFailed'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <section className="hatch" data-testid="profile-header">
            <div className="card flex items-center gap-3.5 px-4 py-3">
                <span className="grid size-11 flex-none place-items-center rounded-full bg-brand-soft text-[20px] font-bold text-brand-ink" aria-hidden>
                    {(editing ? draft.trim() : current)?.[0]?.toUpperCase() || '?'}
                </span>
                <div className="min-w-0 flex-1">
                    {editing ? (
                        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
                            <input
                                ref={input}
                                value={draft}
                                onChange={(e) => { setDraft(e.target.value); setError(null); }}
                                onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } }}
                                aria-label={t('nameLabel')}
                                aria-invalid={!!error}
                                maxLength={80}
                                disabled={saving}
                                className="h-10 min-w-0 flex-1 rounded-lg bg-page px-3 text-[18px] font-bold shadow-[inset_0_0_0_1px_var(--line)] outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            />
                            <button type="submit" className="btn btn-primary" disabled={saving}><Check /> {saving ? t('submitting') : t('save')}</button>
                            <button type="button" className="btn btn-ghost" onClick={cancel} disabled={saving}><X /> {t('cancel')}</button>
                            {error && <p role="alert" className="w-full text-[12.5px] text-down">{error}</p>}
                        </form>
                    ) : (
                        <h1 dir="auto" className="flex min-w-0 items-center gap-1.5 text-[22px] font-bold tracking-[-0.03em]">
                            <span className="truncate">{current}</span>
                            <button type="button" onClick={start} className="btn btn-ghost size-8 flex-none p-0" aria-label={t('editName')} title={t('editName')}>
                                <Pencil className="size-4" />
                            </button>
                        </h1>
                    )}
                    <p className="truncate text-faint">{email}</p>
                </div>
            </div>
        </section>
    );
}
