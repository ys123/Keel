'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { deleteIbkrConnection, saveIbkrConnection, type IbkrStatus } from '@/lib/actions/ibkr.actions';
import IbkrSyncControls from '@/components/ibkr/IbkrSyncControls';
import { testIbkrConnection } from '@/lib/background/client';

// Profile → Broker connection → IBKR (R10). The token is sent once, saved encrypted, and never shown again (only its
// last four characters). Saving or removing needs the account password, like the API keys.
export default function IbkrConnectionForm({ status }: { status: IbkrStatus }) {
    const t = useTranslations('Ibkr');
    const router = useRouter();
    const [token, setToken] = useState('');
    const [queryId, setQueryId] = useState(status.queryId ?? '');
    const [expiresOn, setExpiresOn] = useState(status.expiresOn ?? '');
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);

    const run = async (fn: () => Promise<void>) => {
        setBusy(true);
        try { await fn(); } catch { toast.error(t('errors.failed')); } finally { setBusy(false); }
    };
    const save = (e: FormEvent) => {
        e.preventDefault();
        void run(async () => {
            const r = await saveIbkrConnection({ token, queryId, expiresOn, currentPassword: password });
            if (!r.ok) return void toast.error(t(`errors.${r.error}`));
            toast.success(t('saved'));
            setToken('');
            setPassword('');
            router.refresh();
        });
    };
    const test = () => run(async () => {
        const r = await testIbkrConnection();
        if (r.ok) toast.success(t('testOk'));
        else toast.error(`${t(`errors.${r.error}`)}${r.code ? ` (${r.code})` : ''}`);
    });
    const remove = () => run(async () => {
        const r = await deleteIbkrConnection({ currentPassword: password });
        if (!r.ok) return void toast.error(t(`errors.${r.error}`));
        toast.success(t('removed'));
        setPassword('');
        router.refresh();
    });

    const input = 'h-8 rounded-md border border-input bg-transparent px-2';
    return (
        <div className="flex flex-col gap-3 text-[13px]">
            {status.connected && (
                <p className={status.unreadable || status.token?.state !== 'ok' ? 'text-down' : 'text-faint'}>
                    {status.unreadable ? t('unreadable') : t('savedToken', { last4: status.last4 ?? '', queryId: status.queryId ?? '', date: status.expiresOn ?? '' })}
                    {status.token?.state === 'expiring' && ` · ${t('expiresIn', { days: status.token.daysLeft })}`}
                    {status.token?.state === 'expired' && ` · ${t('expired')}`}
                </p>
            )}
            {/* Backlog 2026-12-16: pull now and the one-time XML upload both live here now (/ledger only shows) */}
            <IbkrSyncControls status={status} upload />
            {status.canSave ? (
                <form onSubmit={save} className="flex flex-col gap-2">
                    <label className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2">
                        <span className="sm:w-28 sm:shrink-0 text-faint">{t('token')}</span>
                        <input type="password" autoComplete="off" className={`${input} w-full min-w-0 sm:w-56`} value={token} onChange={(e) => setToken(e.target.value)}
                            placeholder={status.connected ? t('tokenKeep') : ''} />
                    </label>
                    <label className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2">
                        <span className="sm:w-28 sm:shrink-0 text-faint">{t('queryId')}</span>
                        <input inputMode="numeric" className={`${input} num w-full min-w-0 sm:w-32`} value={queryId} onChange={(e) => setQueryId(e.target.value)} />
                    </label>
                    <label className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2">
                        <span className="sm:w-28 sm:shrink-0 text-faint">{t('expiresOn')}</span>
                        <input type="date" className={`${input} num w-full min-w-0 sm:w-auto`} value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
                    </label>
                    <label className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2">
                        <span className="sm:w-28 sm:shrink-0 text-faint">{t('password')}</span>
                        <input type="password" autoComplete="current-password" className={`${input} w-full min-w-0 sm:w-56`} value={password} onChange={(e) => setPassword(e.target.value)} />
                    </label>
                    <div className="flex flex-wrap gap-2">
                        <button type="submit" className="btn btn-primary h-8" disabled={busy || !password || !queryId || !expiresOn || (!status.connected && !token)}>{t('save')}</button>
                        {status.connected && <button type="button" className="btn btn-ghost h-8" disabled={busy} onClick={test}>{t('test')}</button>}
                        {status.connected && <button type="button" className="btn btn-ghost h-8" disabled={busy || !password} onClick={remove}>{t('remove')}</button>}
                    </div>
                </form>
            ) : (
                <p className="text-faint">{status.cannotSaveReason === 'no-master-key' ? t('noMasterKey') : t('needsPassword')}</p>
            )}
            <details id="ibkr-setup" className="text-[12px] text-faint">
                <summary className="cursor-pointer">{t('setupTitle')}</summary>
                <ol className="mt-1 list-decimal ps-5">
                    <li>{t('setup1')}</li>
                    <li>{t('setup2')}</li>
                    <li>{t('setup3')}</li>
                    <li>{t('setup4')}</li>
                </ol>
            </details>
        </div>
    );
}
