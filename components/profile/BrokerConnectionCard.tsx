import Link from 'next/link';
import InfoTip from '@/components/ui/info-tip';
import { useLocale, useTranslations, useTimeZone } from 'next-intl';
import { Building2 } from 'lucide-react';
import type { IbkrStatus } from '@/lib/actions/ibkr.actions';
import IbkrConnectionForm from '@/components/ibkr/IbkrConnectionForm';
import type { AuditRow } from '@/lib/audit';
import { whenFormat } from '@/lib/display-time';

// The brokers only (R16): IBKR (R10) is pulled every day through the Flex Web Service, its row holds the token form,
// the last pull, "Pull now" and the XML upload (setup steps folded). Schwab has no usable API: its row says how data gets
// in (CSV import, further down this tab), when it last did, and whether the ledger matched the latest Schwab numbers. Data sources and
// daily bars are system status and live in DataSourcesCard, in the right column.
export type LedgerSummary = { lastImportAt: string | null; reconciled: boolean | null; lastReconciledAsOf?: string | null; account?: string };

export default function BrokerConnectionCard({ ledger, ibkr, audit = [] }: { ledger: LedgerSummary; ibkr: IbkrStatus; audit?: AuditRow[] }) {
    const t = useTranslations('BrokerConnectionCard');
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const when = (iso: string) => new Date(iso).toLocaleString(locale, whenFormat(timeZone));

    return (
        <ul className="row-list">
            <li id="ibkr" className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-start sm:gap-3">
                <span className="bento-ico"><Building2 /></span>
                <div className="w-full min-w-0 flex-1">
                    <p className="mb-2 flex items-center gap-1 font-semibold">{t('ibkr')}<InfoTip label={t('ibkr')} guide="ibkr">{t('ibkrHow')}</InfoTip></p>
                    <IbkrConnectionForm status={ibkr} />
                </div>
                {ibkr.connected && ibkr.lastSyncOk !== undefined && !(ibkr.lastSyncOk && ibkr.lastWarnings?.length) && (
                    <span className={`pill ${ibkr.lastSyncOk ? 'is-up' : 'is-down'}`}>{ibkr.lastSyncOk ? t('ibkrOk') : t('ibkrFailed')}</span>
                )}
            </li>
            <li className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-start sm:gap-3">
                <span className="bento-ico"><Building2 /></span>
                <div className="w-full min-w-0 flex-1">
                    <p className="flex items-center gap-1 font-semibold">{t('schwab')}<InfoTip label={t('schwab')} guide="schwab-import">{t('schwabHow')}</InfoTip></p>
                    <p className="text-[12px] text-faint">{t('schwabTraits')}</p>
                    <p className="text-[12px] text-faint">{ledger.lastImportAt ? t('lastImported', { time: when(ledger.lastImportAt) }) : t('neverImported')}</p>
                    <p className="text-[12px] text-faint" data-last-reconciled>
                        <Link href={ledger.account ? `/ledger?account=${encodeURIComponent(ledger.account)}#reconcile-${ledger.account}` : '/ledger'} className="underline underline-offset-2">{ledger.lastReconciledAsOf ? t('lastReconciled', { date: ledger.lastReconciledAsOf }) : t('neverReconciled')}</Link>
                    </p>
                    {ledger.account && <a href={`#data-in-${ledger.account}`} className="btn btn-ghost mt-2 h-7">{t('goImport')}</a>}
                </div>
                {ledger.reconciled !== null && (
                    <span className={`pill ${ledger.reconciled ? 'is-up' : 'is-down'}`}>{ledger.reconciled ? t('reconciledOk') : t('reconciledBad')}</span>
                )}
            </li>
            {/* R35: saving, replacing, removing and testing a token or key; never the secret itself */}
            <li className="px-3.5 py-3" data-audit>
                <p className="text-[12px] font-semibold">{t('auditTitle')}</p>
                {audit.length === 0 ? (
                    <p className="text-[12px] text-faint">{t('auditNone')}</p>
                ) : (
                    <ul className="mt-1 space-y-0.5 text-[12px] text-faint">
                        {audit.map((a, i) => (
                            <li key={`${a.at}-${i}`} className="flex flex-wrap gap-x-2">
                                <span className="tabular-nums">{when(a.at)}</span>
                                <span>{t(`auditTarget.${a.target}`)}</span>
                                <span>{t(`auditOp.${a.op}`)}</span>
                                <span className={a.result === 'ok' ? '' : 'text-down'}>{a.result === 'ok' ? t('auditOk') : a.result}</span>
                                {a.last4 && <span className="tabular-nums">…{a.last4}</span>}
                            </li>
                        ))}
                    </ul>
                )}
            </li>
        </ul>
    );
}
