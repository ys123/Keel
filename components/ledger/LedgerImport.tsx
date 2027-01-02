'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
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

    const [choices, setChoices] = useState<Record<number, 'same' | 'distinct'>>({});
    const run = async (f: { name: string; text: string }, review?: { token: string; choices: ('same' | 'distinct')[] }) => {
        setBusy(true);
        try {
            const r = await importSchwabCsv(f.name, f.text, portfolioId, review);
            setChoices({});
            if (!r.ok) router.refresh();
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
        <div className="flex min-w-0 flex-col gap-3 has-[div:nth-child(2)]:basis-full">
            <div>
                <input ref={input} type="file" accept=".csv,text/csv" className="hidden" onChange={onFile} />
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => input.current?.click()}>
                    <Upload className="size-4" /> {busy ? t('importing') : t('importButton')}
                </button>
            </div>

            {result && result.ok && (
                <div className="text-[13px]">
                    <p>{t('importDone', { added: result.added, skipped: result.skipped })}</p>
                    {!!result.updated && <p>{t('reclassified', { count: result.updated })}</p>}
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
                            {([...CASH_FLOW_TYPES, 'buy', 'sell', 'share_adjustment'] as const).map((type) => (
                                <button key={type} type="button" className="btn btn-ghost h-7" disabled={busy} onClick={() => classify(u.action, type)}>
                                    {t(`types.${type}`)}
                                </button>
                            ))}
                        </div>
                    ))}
                    <p className="text-faint">{t('unknownActionsHelp')}</p>
                </div>
            )}
            {result && !result.ok && result.error === 'creditReview' && file && (
                <div className="grid gap-3 break-words text-sm">
                    <p role="alert" className="text-warn">{t('creditReview')}</p>
                    {result.candidates.map((c, i) => (
                        <fieldset key={i} className="min-w-0 rounded border border-line p-2">
                            <legend>{c.date} · USD {(c.cents / 100).toFixed(2)}</legend>
                            <p>{t('creditWas', { text: c.prior || '—' })}</p>
                            <p>{t('creditNow', { text: c.incoming || '—' })}</p>
                            {(['same', 'distinct'] as const).map(choice => (
                                <label key={choice} className="flex items-center gap-2 py-2">
                                    <input type="radio" disabled={busy} name={portfolioId + '-credit-' + i} checked={choices[i] === choice}
                                        onChange={() => setChoices(prev => ({ ...prev, [i]: choice }))} />
                                    {t(choice === 'same' ? 'creditSame' : 'creditDistinct')}
                                </label>
                            ))}
                        </fieldset>
                    ))}
                    <button type="button" className="btn btn-primary" disabled={busy || result.candidates.some((_, i) => !choices[i])}
                        onClick={() => run(file, { token: result.token, choices: result.candidates.map((_, i) => choices[i]) })}>{t('creditApply')}</button>
                </div>
            )}
            {result && !result.ok && result.error !== 'unknownActions' && result.error !== 'creditReview' && (
                <div className="text-[13px] text-down">
                    <p>{t(`errors.${result.error}`)}</p>
                    {'problems' in result && result.problems?.map((p) => <p key={p.line}>{t('lineProblem', { line: p.line, problem: p.problem })}</p>)}
                </div>
            )}
        </div>
    );
}
