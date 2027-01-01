import SchwabCredentials from '@/components/profile/SchwabCredentials';
import type { SchwabStatus } from '@/lib/secrets/schwab';
import type { IbkrStatus } from '@/lib/actions/ibkr.actions';
import IbkrConnectionForm from '@/components/ibkr/IbkrConnectionForm';
import type { AuditRow } from '@/lib/audit';
import { whenFormat } from '@/lib/display-time';
import Link from 'next/link';
import { useLocale, useTimeZone, useTranslations } from 'next-intl';
import { ArrowRight, FileUp, History } from 'lucide-react';
import { TipText } from '@/components/ui/info-tip';
import Panel from '@/components/Panel';
import LedgerImport from '@/components/ledger/LedgerImport';
import { entryHref, profileHref } from '@/lib/profile-tabs';
import type { ActionRules } from '@/lib/ledger/schwab-csv';
import type { PortfolioRole, PortfolioSource } from '@/lib/portfolio-rules';

export type LedgerSummary = { lastImportAt: string | null; reconciled: boolean | null; lastReconciledAsOf?: string | null; account?: string };

export type BrokerPortfolio = {
    id: string; name: string; role: PortfolioRole; source: PortfolioSource;
    lastImport: { at: string; added: number; skipped: number } | null;
    rules: { action: string; type: ActionRules[string] }[];
    asOf?: string; matched?: boolean; syncTarget?: boolean;
};

export default function BrokerConnectionCard({ ledger, schwab, ibkr, audit = [], entry = [] }: {
    ledger: LedgerSummary; schwab: SchwabStatus; ibkr: IbkrStatus; audit?: AuditRow[]; entry?: BrokerPortfolio[];
}) {
    const t = useTranslations('BrokerConnectionCard');
    const tp = useTranslations('ProfilePage');
    const p = useTranslations('Portfolio');
    const tl = useTranslations('LedgerPage');
    const ui = useTranslations('ProfileUI');
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const when = (iso: string) => new Date(iso).toLocaleString(locale, whenFormat(timeZone));
    const flex = entry.find(row => row.source === 'ibkr_flex' && row.syncTarget);
    const csvs = entry.filter(row => row.source === 'schwab_csv');
    return <>
        <Panel title={t('schwab')} info={tl('importHelp')} guide="schwab-import">
            <div className="profile-schwab">
                <div className="grid min-w-0 content-start gap-3 p-4">
                    <div className="profile-row"><span className="bento-ico"><FileUp /></span><strong>{p('sources.schwab_csv')}</strong></div>
                    <p className="text-faint">{t('schwabHow')}</p>
                    {!csvs.length && <Link className="profile-link" href={profileHref('portfolio')}>{t('addCsv')}<ArrowRight /></Link>}
                    {csvs.map(row => <div key={row.id} id={`data-in-${row.id}`} className="border-t border-border pt-3">
                        <div data-data-in={row.id} className="grid min-w-0 gap-3">
                            <div className="profile-row">
                                <div className="min-w-0 flex-1">
                                    <b>{row.name}</b> <span className="pill">{p(`roles.${row.role}`)}</span>
                                    <p className="section-sub mt-1 text-xs text-faint">{row.lastImport ? tl('lastImport', { time: when(row.lastImport.at), added: row.lastImport.added, skipped: row.lastImport.skipped }) : t('neverImported')}</p>
                                </div>
                                <LedgerImport portfolioId={row.id} />
                            </div>
                            {row.rules.length > 0 && <details className="profile-disclosure">
                                <summary>{tl('rulesTitle')} ({row.rules.length})</summary>
                                <ul className="row-list">{row.rules.map(rule => <li key={rule.action} className="profile-row justify-between py-2"><span>{rule.action}</span><span>{tl(`types.${rule.type}`)}</span></li>)}</ul>
                            </details>}
                            <div className="profile-row justify-between border-t border-border pt-3" data-last-reconciled>
                                <Link className="text-xs text-faint hover:underline" href={`/ledger?account=${encodeURIComponent(row.id)}#reconcile-${row.id}`}>
                                    {row.asOf ? t('lastReconciled', { date: row.asOf }) : t('neverReconciled')}
                                    {row.matched !== undefined && <span className={row.matched ? 'text-up' : 'text-down'}> · {t(row.matched ? 'reconciledOk' : 'reconciledBad')}</span>}
                                </Link>
                                <Link className="profile-link" href={entryHref(row.id, true)}>{ui('statement')}<ArrowRight /></Link>
                            </div>
                        </div>
                    </div>)}
                </div>
                <SchwabCredentials key={schwab.state} status={schwab} blocked={ibkr.cannotSaveReason}
                    updated={schwab.state === 'saved' ? when(schwab.updatedAt) : undefined} />
            </div>
        </Panel>
        <Panel id="broker-connection" title={t('ibkr')} info={<><TipText>{tp('brokerConnectionSub')}</TipText><TipText>{t('ibkrHow')}</TipText></>} guide="ibkr">
            <div id="ibkr" className="p-4">
                {!flex && <div className="profile-row justify-between text-faint">
                    {ui('noFlex')}<Link href={profileHref('portfolio')} className="profile-link">{ui('manage')}<ArrowRight /></Link>
                </div>}
                {(flex || ibkr.connected || !entry.length) && <IbkrConnectionForm status={ibkr} portfolio={flex} />}
            </div>
        </Panel>
        {!entry.length && ledger.account && <Link className="profile-link" href={`/ledger?account=${encodeURIComponent(ledger.account)}`}>{ui('ledger')}</Link>}
        {entry.filter(row => row.source === 'manual').map(row => <Panel key={row.id} id={`data-in-${row.id}`}>
            <div className="profile-row p-4"><b>{row.name}</b><span className="text-faint">{p('sources.manual')}</span>
                <Link href={entryHref(row.id)} className="profile-link ms-auto">{ui('record')}<ArrowRight /></Link>
            </div>
        </Panel>)}
        <Panel>
            <details className="profile-disclosure p-4" data-audit>
                <summary><History className="me-2 inline size-4" />{t('auditTitle')}</summary>
                {audit.length === 0 ? <p className="text-xs text-faint">{t('auditNone')}</p> :
                    <ul className="row-list text-xs text-faint">{audit.map((a, i) => (
                        <li key={`${a.at}-${i}`} className="profile-row justify-between py-2">
                            <span className="tabular-nums">{when(a.at)}</span>
                            <span>{t(`auditTarget.${a.target}`)} {a.last4 && `…${a.last4}`}</span>
                            <span>{t(`auditOp.${a.op}`)}</span>
                            <span className={a.result === 'ok' ? 'text-up' : 'text-down'}>{a.result === 'ok' ? t('auditOk') : a.result}</span>
                        </li>
                    ))}</ul>}
            </details>
        </Panel>
        <Link href={profileHref('portfolio')} className="profile-link self-end">{ui('manage')}<ArrowRight /></Link>
    </>;
}
