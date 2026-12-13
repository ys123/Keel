'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Upload } from 'lucide-react';
import { importSchwabCsv, setActionRule, type ImportResult } from '@/lib/actions/ledger.actions';
import { CASH_FLOW_TYPES } from '@/lib/ledger/types';

// Pick the CSV exported from Schwab → Accounts → History → Export. The file is read in the browser and its text
// sent to the server; nothing else leaves the page.
export default function LedgerImport({ portfolioId }: { portfolioId?: string }) {
    const t = useTranslations('LedgerPage');
    const router = useRouter();
    const input = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<ImportResult | null>(null);
    const [file, setFile] = useState<{ name: string; text: string } | null>(null);

    const run = async (f: { name: string; text: string }) => {
        setBusy(true);
        try {
            const r = await importSchwabCsv(f.name, f.text, portfolioId);
            setResult(r);
            if (r.ok) {
                toast.success(t('importDone', { added: r.added, skipped: r.skipped }));
                router.refresh();
            }
        } catch {
            setResult({ ok: false, error: 'failed' });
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
        await run(f);
    };

    const classify = async (action: string, type: string) => {
        const r = await setActionRule(action, type);
        if (!r.ok) return toast.error(t('errors.invalid'));
        if (file) await run(file); // try the same file again with the new rule
    };

    return (
        <div className="flex flex-col gap-3 p-4">
            <div>
                <input ref={input} type="file" accept=".csv,text/csv" className="hidden" onChange={onFile} />
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => input.current?.click()}>
                    <Upload className="size-4" /> {busy ? t('importing') : t('importButton')}
                </button>
            </div>

            {result && result.ok && (
                <div className="text-[13px]">
                    <p>{t('importDone', { added: result.added, skipped: result.skipped })}</p>
                    {result.warnings.map((w) => <p key={w} className="text-faint">{w}</p>)}
                </div>
            )}
            {result && !result.ok && result.error === 'unknownActions' && (
                <div className="flex flex-col gap-2 text-[13px]">
                    <p className="text-down">{t('unknownActions')}</p>
                    {result.unknown.map((u) => (
                        <div key={u.action} className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold">{u.action}</span>
                            <span className="text-faint">×{u.count} · {u.example}</span>
                            {CASH_FLOW_TYPES.map((type) => (
                                <button key={type} type="button" className="btn btn-ghost h-7" disabled={busy} onClick={() => classify(u.action, type)}>
                                    {t(`types.${type}`)}
                                </button>
                            ))}
                        </div>
                    ))}
                    <p className="text-faint">{t('unknownActionsHelp')}</p>
                </div>
            )}
            {result && !result.ok && result.error !== 'unknownActions' && (
                <div className="text-[13px] text-down">
                    <p>{t(`errors.${result.error}`)}</p>
                    {'problems' in result && result.problems?.map((p) => <p key={p.line}>{t('lineProblem', { line: p.line, problem: p.problem })}</p>)}
                </div>
            )}
        </div>
    );
}
