'use client';

import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowUpRight, LockKeyhole, Trash2 } from 'lucide-react';
import { toast } from '@/lib/toast';
import { saveSchwabCredentials, deleteSchwabCredentials } from '@/lib/actions/schwab.actions';
import type { SchwabStatus } from '@/lib/secrets/schwab';

const subscribe = () => () => {};
const securePage = () => window.isSecureContext && (location.protocol === 'https:' ||
    ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname));

export default function SchwabCredentials({ status, blocked, updated }: {
    status: SchwabStatus; blocked?: 'no-master-key' | 'no-password'; updated?: string;
}) {
    const t = useTranslations('SchwabApp');
    const secure = useSyncExternalStore(subscribe, securePage, () => null);
    const [mode, setMode] = useState<'view' | 'replace' | 'delete'>('view');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const exists = status.state === 'saved' || status.state === 'unreadable';
    const deleting = mode === 'delete';
    const restriction = secure === false ? 'insecure' : status.state === 'unavailable' ? 'unavailable' : blocked;
    const changeMode = (next: typeof mode) => { setError(''); setMode(next); };
    // Page-scoped toast: the saved/removed note must not follow the user to other pages.
    useEffect(() => () => { toast.dismiss('schwab-credentials'); }, []);

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (busy || !secure || (restriction && !deleting)) return;
        const form = event.currentTarget;
        const value = (id: string) => (form.elements.namedItem(id) as HTMLInputElement).value;
        setBusy(true);
        setError('');
        try {
            const password = value('keel-confirm');
            const result = deleting ? await deleteSchwabCredentials(password) : await saveSchwabCredentials({
                appKey: value('schwab-app-key'), appSecret: value('schwab-app-secret'), currentPassword: password,
            });
            if (!result.ok) return setError(t(result.error));
            form.reset();
            changeMode('view');
            toast.success(t(deleting ? 'removed' : 'saved'), { id: 'schwab-credentials' });
        } catch {
            setError(t('failed'));
        } finally {
            const password = form.elements.namedItem('keel-confirm') as HTMLInputElement | null;
            if (password) password.value = '';
            setBusy(false);
        }
    };

    return <div id="schwab-api" className="grid min-w-0 content-start gap-3 p-4">
        <div className="profile-row">
            <span className={`pill ${status.state === 'saved' ? 'is-up' : ''}`}>{t(status.state)}</span>
            {updated && <p className="text-xs text-faint">{t('updated', { time: updated })}</p>}
        </div>
        <p className="text-faint">{t('scope')}</p>
        {restriction && restriction !== 'unavailable' && <p className="text-warn" role="alert">{t(restriction)}</p>}
        {status.state === 'unreadable' && !blocked && <p className="text-warn">{t('recover')}</p>}
        {exists && mode === 'view' ?
            <div className="profile-row">
                {!restriction && <button type="button" className="btn btn-ghost" disabled={!secure} onClick={() => changeMode('replace')}>{t('replace')}</button>}
                {secure && blocked !== 'no-password' && <button type="button" className="btn btn-ghost text-down" onClick={() => changeMode('delete')}><Trash2 className="size-4" />{t('remove')}</button>}
            </div> :
            (!restriction || deleting) && <form key={mode} autoComplete="off" onSubmit={submit} className="grid min-w-0 gap-3">
                <fieldset disabled={busy || !secure} className="profile-credentials min-w-0">
                    {deleting ? <p className="col-span-full text-warn">{t('confirm')}</p> : <>
                        {mode === 'replace' && <p className="col-span-full">{t('replaceHint')}</p>}
                        <label className="grid min-w-0 gap-1.5">App Key
                            <input id="schwab-app-key" type="password" autoComplete="off" required maxLength={512} spellCheck={false} />
                        </label>
                        <label className="grid min-w-0 gap-1.5">App Secret
                            <input id="schwab-app-secret" type="password" autoComplete="off" required maxLength={512} spellCheck={false} />
                        </label>
                    </>}
                    <label className="col-span-full grid min-w-0 gap-1.5">{t('password')}
                        <input id="keel-confirm" type="password" autoComplete="current-password" required />
                    </label>
                    {error && <p role="alert" className="col-span-full text-down">{error}</p>}
                    <div className="profile-row col-span-full">
                        <button type="submit" className={deleting ? 'btn btn-ghost text-down' : 'btn btn-primary'}>
                            {deleting ? <Trash2 className="size-4" /> : <LockKeyhole className="size-4" />}
                            {t(busy ? 'working' : deleting ? 'confirmDelete' : 'save')}
                        </button>
                        {exists && <button type="button" className="btn btn-ghost" onClick={() => changeMode('view')}>{t('cancel')}</button>}
                    </div>
                </fieldset>
            </form>}
        <p className="text-xs text-faint">{t('privacy')}</p>
        <a className="profile-link justify-self-start" href="https://developer.schwab.com/dashboard/apps" target="_blank" rel="noreferrer">{t('portal')}<ArrowUpRight /></a>
    </div>;
}
