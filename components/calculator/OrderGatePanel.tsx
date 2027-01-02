'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { RefreshCw } from 'lucide-react';
import { brokerImportHref, entryHref } from '@/lib/profile-tabs';
import type { PortfolioSource } from '@/lib/portfolio-rules';

const usd = (c: number) => `${c < 0 ? '-' : ''}$${(Math.abs(c) / 100).toFixed(2)}`;

/**
 * G6 B4/B5: the gate reasons sit beside the copy buttons, not in the notes or parameter area below.
 * Unknown cash names the frozen amount and the import/manual paths; an unverified corporate action
 * offers refresh or a recorded manual attestation (source + checkbox).
 */
export default function OrderGatePanel({ cashUnknown, cashEvidence, actionUnknown, reservedCents, account, source, brokerName,
    referenceDate, priceSource, attestSource, attested, actionLine, onRefresh, onAttestSource, onAttestChecked }: {
    cashUnknown: boolean;
    /** Manual-only ledger without (or with a stale) reconciled statement names its own fix (B-10). */
    cashEvidence?: 'manual' | 'manual_stale';
    actionUnknown: boolean;
    reservedCents: number;
    account?: string;
    source?: PortfolioSource;
    brokerName: string;
    referenceDate: string;
    priceSource: string;
    attestSource: string;
    attested: boolean;
    actionLine: string | null;
    onRefresh: () => void;
    onAttestSource: (source: string) => void;
    onAttestChecked: (checked: boolean) => void;
}) {
    const t = useTranslations('Calculator');
    return (
        <div className="card flex flex-col gap-2 p-3.5 text-[13px]">
            {cashUnknown && (
                <div data-guard="cash_unknown" className="flex flex-col gap-1.5">
                    <p className="font-semibold text-down">{t(cashEvidence === 'manual_stale' ? 'cashUnknownManualStale'
                        : cashEvidence === 'manual' ? 'cashUnknownManualOnly' : 'cashUnknown', { reserved: usd(reservedCents) })}</p>
                    <p className="flex flex-wrap gap-3">
                        <Link className="underline" href={brokerImportHref(account, source)}>{t('cashUnknownImport', { broker: brokerName })}</Link>
                        {account && <Link className="underline" href={entryHref(account)}>{t('cashUnknownManual')}</Link>}
                    </p>
                </div>
            )}
            {actionUnknown ? (
                <div data-guard="action_unknown" className="flex flex-col gap-1.5">
                    <p className="font-semibold text-down">{t('actionStatusUnknown', { date: referenceDate, source: priceSource })}</p>
                    <p className="flex flex-wrap items-center gap-3">
                        <button type="button" className="btn btn-ghost h-7" onClick={onRefresh}>
                            <RefreshCw className="size-3.5" /> {t('actionRefresh')}
                        </button>
                    </p>
                    <label className="flex flex-col gap-1">
                        <span className="text-faint">{t('actionAttestSource')}</span>
                        <input className="h-9 rounded-md border border-input bg-transparent px-2.5" maxLength={100}
                            value={attestSource}
                            onChange={(e) => onAttestSource(e.target.value)} />
                    </label>
                    <label className="flex items-start gap-2">
                        <input type="checkbox" className="mt-0.5" disabled={!attestSource.trim()}
                            checked={attested}
                            onChange={(e) => onAttestChecked(e.target.checked)} />
                        {t('actionAttest')}
                    </label>
                </div>
            ) : actionLine && <p className="text-faint" data-action-status>{actionLine}</p>}
        </div>
    );
}
