'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { deleteIbkrConnection, saveIbkrConnection, type IbkrStatus } from '@/lib/actions/ibkr.actions';
import IbkrSyncControls from '@/components/ibkr/IbkrSyncControls';
import { testIbkrConnection } from '@/lib/background/client';

// Profile → Broker connection → IBKR (R10). The token is sent once, saved encrypted, and never shown again (only its
// last four characters). Saving or removing needs the account password, like the API keys.
export default function IbkrConnectionForm({ status, portfolio }: { status: IbkrStatus; portfolio?: { id: string; name: string } }) {
    const t = useTranslations('Ibkr');
    const ui = useTranslations('ProfileUI');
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
            <div className="profile-row">
                <strong>{ui('flex')}</strong>
                <span className={`pill ${status.connected && !status.unreadable && status.token?.state === 'ok' ? 'is-up' : ''}`}>
                    {ui(!status.connected ? 'notSet' : status.unreadable || status.token?.state !== 'ok' ? 'attention' : 'connected')}
                </span>
                {portfolio && <span className="text-faint">{portfolio.name} · USD</span>}
            </div>
            {status.connected && (
                <p className={status.unreadable || status.token?.state !== 'ok' ? 'text-down' : 'text-faint'}>
                    {status.unreadable ? t('unreadable') : t('savedToken', { last4: status.last4 ?? '', queryId: status.queryId ?? '', date: status.expiresOn ?? '' })}
                    {status.token?.state === 'expiring' && ` · ${t('expiresIn', { days: status.token.daysLeft })}`}
                    {status.token?.state === 'expired' && ` · ${t('expired')}`}
                </p>
            )}
            {/* Backlog 2026-12-16: pull now and the one-time XML upload both live here now (/ledger only shows) */}
            <IbkrSyncControls status={status} upload account={portfolio?.id} />
            <details className="profile-disclosure border-t border-border pt-3" open={!status.connected || status.unreadable || status.token?.state === 'expired'}>
                <summary>{ui('connection')}</summary>
            {status.canSave ? (
                <form onSubmit={save} className="profile-credentials">
                    <label className="grid min-w-0 gap-1.5">
                        <span className=" sm:shrink-0 text-faint">{t('token')}</span>
                        <input type="password" autoComplete="off" className={`${input} w-full min-w-0`} value={token} onChange={(e) => setToken(e.target.value)}
                            placeholder={status.connected ? t('tokenKeep') : ''} />
                    </label>
                    <label className="grid min-w-0 gap-1.5">
                        <span className=" sm:shrink-0 text-faint">{t('queryId')}</span>
                        <input inputMode="numeric" className={`${input} num w-full min-w-0`} value={queryId} onChange={(e) => setQueryId(e.target.value)} />
                    </label>
                    <label className="grid min-w-0 gap-1.5">
                        <span className=" sm:shrink-0 text-faint">{t('expiresOn')}</span>
                        <input type="date" className={`${input} num w-full min-w-0`} value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
                    </label>
                    <label className="grid min-w-0 gap-1.5">
                        <span className=" sm:shrink-0 text-faint">{t('password')}</span>
                        <input type="password" autoComplete="current-password" className={`${input} w-full min-w-0`} value={password} onChange={(e) => setPassword(e.target.value)} />
                    </label>
                    <div className="profile-row col-span-full">
                        <button type="submit" className="btn btn-primary h-8" disabled={busy || !password || !queryId || !expiresOn || (!status.connected && !token)}>{t('save')}</button>
                        {status.connected && <button type="button" className="btn btn-ghost h-8" disabled={busy} onClick={test}>{t('test')}</button>}
                        {status.connected && <button type="button" className="btn btn-ghost h-8" disabled={busy || !password} onClick={() => { if (window.confirm(ui('disconnect'))) remove(); }}>{t('remove')}</button>}
                    </div>
                </form>
            ) : (
                <p className="text-faint">{status.cannotSaveReason === 'no-master-key' ? t('noMasterKey') : t('needsPassword')}</p>
            )}
            <details id="ibkr-setup" className="mt-3 text-[12px] text-faint">
                <summary className="cursor-pointer">{t('setupTitle')}</summary>
                <ol className="mt-1 list-decimal ps-5">
                    <li>{t('setup1')}</li>
                    <li>{t('setup2')}</li>
                    <li>{t('setup3')}</li>
                    <li>{t('setup4')}</li>
                </ol>
            </details>
            </details>
        </div>
    );
}
