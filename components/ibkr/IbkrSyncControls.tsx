'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations, useTimeZone } from 'next-intl';
import { toast } from 'sonner';
import { RefreshCw, Upload } from 'lucide-react';
import { uploadIbkrXml, type IbkrStatus } from '@/lib/actions/ibkr.actions';
import { setActionRule } from '@/lib/actions/ledger.actions';
import { ibkrRuleKey } from '@/lib/ibkr/parse';
import { CASH_FLOW_TYPES } from '@/lib/ledger/types';
import { syncIbkrNow } from '@/lib/background/client';
import { whenFormat } from '@/lib/display-time';

type Result = Awaited<ReturnType<typeof syncIbkrNow>> | Awaited<ReturnType<typeof uploadIbkrXml>>;

// The IBKR pull on Profile (R10): when it last ran and how, "Pull now" (once connected), and (with `upload`) a one-time upload
// of history XML exported from Client Portal. A Cash Transactions type the parser doesn't know stops the whole batch;
// it is listed here to classify, then the same pull or file runs again.
const NOT_FLEX_KINDS = ['csv', 'html', 'empty', 'xml-no-statement', 'text'] as const;

export default function IbkrSyncControls({ status, upload = false }: { status: IbkrStatus; upload?: boolean }) {
    const t = useTranslations('Ibkr');
    const tl = useTranslations('LedgerPage');
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const router = useRouter();
    const input = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);
    const [file, setFile] = useState<{ name: string; text: string } | null>(null);
    const [paused, setPaused] = useState(status.paused);
    const when = (iso: string) => new Date(iso).toLocaleString(locale, whenFormat(timeZone));

    const show = (r: Result) => {
        if (r.ok) {
            setPaused([]);
            toast.success(t('pulled', { added: r.added, skipped: r.skipped }));
            router.refresh();
            return;
        }
        if (r.error === 'unknownTypes' && 'unknown' in r && r.unknown) setPaused(r.unknown);
        // 2026-12-17: say what came back instead (a CSV query, an IBKR error code, an HTML page…)
        const got = r.error === 'notFlex' && 'got' in r && r.got ? r.got : '';
        const hint = !got ? '' : got.startsWith('ibkr-') ? t('notFlexGot.ibkr', { code: got.slice(5) })
            : (NOT_FLEX_KINDS as readonly string[]).includes(got) ? t(`notFlexGot.${got as (typeof NOT_FLEX_KINDS)[number]}`) : t('notFlexGot.other', { what: got });
        toast.error(hint ? `${t(`errors.${r.error}`)}：${hint}` : t(`errors.${r.error}`), hint ? { duration: 12_000 } : undefined);
    };
    const pull = async (f = file) => {
        setBusy(true);
        try {
            show(f ? await uploadIbkrXml(f.name, f.text) : await syncIbkrNow());
        } catch {
            toast.error(t('errors.failed'));
        } finally {
            setBusy(false);
        }
    };
    const onFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const picked = event.target.files?.[0];
        event.target.value = '';
        if (!picked) return;
        const f = { name: picked.name, text: await picked.text() };
        setFile(f);
        await pull(f);
    };
    const classify = async (type: string, as: string) => {
        const r = await setActionRule(ibkrRuleKey(type), as);
        if (!r.ok) return toast.error(t('errors.failed'));
        await pull();
    };

    return (
        <div className="flex flex-col gap-2 text-[13px]">
            <p className="text-faint">
                {status.lastSyncAt
                    ? `${t('lastPull', { time: when(status.lastSyncAt) })} · ${status.lastSyncOk ? t('pullOk', { added: status.lastAdded ?? 0 }) : t('pullFailed', { error: status.lastError ?? '' })}`
                    : t('neverPulled')}
            </p>
            <div className="flex flex-wrap gap-2">
                {status.connected && (
                    <button type="button" className="btn btn-ghost h-8" disabled={busy} onClick={() => { setFile(null); void pull(null); }}>
                        <RefreshCw className="size-4" /> {busy ? t('pulling') : t('pullNow')}
                    </button>
                )}
                {upload && (
                    <>
                        <input ref={input} type="file" accept=".xml,text/xml,application/xml" className="hidden" onChange={onFile} />
                        <button type="button" className="btn btn-ghost h-8" disabled={busy} onClick={() => input.current?.click()}>
                            <Upload className="size-4" /> {t('uploadXml')}
                        </button>
                    </>
                )}
            </div>
            {/* Test report BUG-08: what the last pull read but could not book is listed, never dropped silently */}
            {status.lastWarnings && status.lastWarnings.length > 0 && (
                <details className="text-down" data-ibkr-unbooked>
                    <summary className="cursor-pointer">{t('unbooked', { count: status.lastWarnings.length })}</summary>
                    <ul className="mt-1 flex flex-col gap-0.5 text-[12px] text-faint">
                        {status.lastWarnings.map((w) => <li key={w} className="mono">{w}</li>)}
                    </ul>
                    <p className="mt-1 text-[12px] text-faint">{t('unbookedHelp')}</p>
                </details>
            )}
            {paused.length > 0 && (
                <div className="flex flex-col gap-2">
                    <p className="text-down">{t('pausedTitle')}</p>
                    {paused.map((u) => (
                        <div key={u.action} className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold">{u.action}</span>
                            <span className="text-faint">×{u.count}{u.example ? ` · ${u.example}` : ''}</span>
                            {CASH_FLOW_TYPES.map((type) => (
                                <button key={type} type="button" className="btn btn-ghost h-7" disabled={busy} onClick={() => classify(u.action, type)}>
                                    {tl(`types.${type}`)}
                                </button>
                            ))}
                        </div>
                    ))}
                    <p className="text-faint">{t('pausedHelp')}</p>
                </div>
            )}
        </div>
    );
}
