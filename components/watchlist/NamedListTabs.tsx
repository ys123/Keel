'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Loader2, Plus, Star, Trash2 } from 'lucide-react';
import { toast } from '@/lib/toast';
import { useTranslations } from 'next-intl';
import { createWatchlistList, deleteWatchlistList, type WatchlistListSummary } from '@/lib/actions/watchlist-lists.actions';
import { cn } from '@/lib/utils';
import { useListSwitch } from './ListSwitch';

// Tabs across the starred list and the named ones. The selection lives in the URL (?list=…), so the
// panel below can stay a server component and fetch quotes for the one list being looked at.
export default function NamedListTabs({
    lists,
    activeId,
    starredCount,
}: {
    lists: WatchlistListSummary[];
    activeId: string | null;
    starredCount: number;
}) {
    const router = useRouter();
    const t = useTranslations('NamedLists');
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [manage, setManage] = useState(false);
    const sw = useListSwitch(activeId);
    const selected = sw.activeId;
    const active = lists.find((l) => l.id === activeId) ?? null;
    // A plain click switches inside a transition; a modified click (new tab) keeps the link's own behaviour
    const onTab = (id: string | null) => (e: React.MouseEvent) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        sw.select(id);
    };
    const spinner = (id: string | null) => sw.pending && selected === id ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null;

    const create = async (e: React.FormEvent) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        try {
            const result = await createWatchlistList(name);
            if ('error' in result) {
                toast.error(result.error);
                return;
            }
            setName('');
            router.push(`/watchlist?list=${result.id}`);
            router.refresh();
        } catch {
            toast.error(t('createFailed'));
        } finally {
            setBusy(false);
        }
    };

    const remove = async () => {
        if (!active || busy) return;
        if (!window.confirm(t('deleteConfirm', { list: active.name }))) return;
        setBusy(true);
        try {
            const result = await deleteWatchlistList(active.id);
            if ('error' in result) {
                toast.error(result.error);
                return;
            }
            router.push('/watchlist');
            router.refresh();
        } catch {
            toast.error(t('deleteFailed'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="flex flex-wrap items-center gap-2 px-1 pb-1">
            <label className="flex min-w-0 flex-1 items-center gap-2 sm:hidden">
                <span className="sr-only">{t('selectList')}</span>
                <select className="h-9 w-full min-w-0 rounded-lg border border-line bg-card px-2 text-sm" value={selected ?? ''} onChange={e => sw.select(e.target.value || null)}>
                    <option value="">{t('starred')} · {starredCount}</option>
                    {lists.map(list => <option key={list.id} value={list.id}>{list.name} · {list.count}</option>)}
                </select>
            </label>
            <div className="hidden min-w-0 flex-wrap items-center gap-1.5 sm:flex">
            <Link href="/watchlist" onClick={onTab(null)} aria-current={!selected ? 'page' : undefined} className={cn('pill h-8', !selected && 'is-up')}>
                <Star className="size-3.5" /> {t('starred')} <span className="num">· {starredCount}</span>{spinner(null)}
            </Link>

            {lists.map((list) => (
                <Link key={list.id} href={`/watchlist?list=${list.id}`} onClick={onTab(list.id)} aria-current={selected === list.id ? 'page' : undefined} className={cn('pill h-8 max-w-full', selected === list.id && 'is-up')}>
                    <span dir="auto" className="truncate">{list.name}</span> <span className="num">· {list.count}</span>{spinner(list.id)}
                </Link>
            ))}

            </div>
            <button type="button" className="btn h-9" aria-expanded={manage} onClick={() => setManage(!manage)}>{t('manageLists')}</button>
            {manage && <div className="flex w-full flex-wrap gap-2 rounded-lg border border-line p-2">
            {active && (
                <button type="button" onClick={remove} disabled={busy} className="pill h-8 is-danger" title={t('deleteTitle', { list: active.name })}>
                    <Trash2 className="size-3.5" /> {t('delete')}
                </button>
            )}

            <form onSubmit={create} className="flex items-center gap-1.5">
                <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t('newListName')}
                    aria-label={t('newListName')}
                    className="h-8 w-40 rounded-full bg-page px-3 text-[13px] shadow-[inset_0_0_0_1px_var(--line)] outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring"
                />
                <button type="submit" disabled={busy || !name.trim()} className="pill h-8" title={t('createTitle')}>
                    <Plus className="size-3.5" /> {t('create')}
                </button>
            </form>
            </div>}
        </div>
    );
}
