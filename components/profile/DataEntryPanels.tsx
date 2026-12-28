import { useLocale, useTimeZone, useTranslations } from 'next-intl';
import Panel from '@/components/Panel';
import { TipText } from '@/components/ui/info-tip';
import LedgerImport from '@/components/ledger/LedgerImport';
import StatementForm from '@/components/ledger/StatementForm';
import ManualEntryForm from '@/components/ledger/ManualEntryForm';
import { whenFormat } from '@/lib/display-time';
import type { ActionRules } from '@/lib/ledger/schwab-csv';
import type { PortfolioSource } from '@/lib/portfolio-rules';

// Backlog 2026-12-16 item 2: Profile is where data comes in, /ledger only shows it. Under the broker connection
// (IBKR token, pull now, XML upload) each Portfolio that is not pulled by itself gets its own block: a Schwab CSV
// Portfolio has the import, its Action rules and the numbers the broker shows; a manual one only the broker numbers.
// Hand-entered rows for any Portfolio come last. The forms are the ones /ledger had (same actions, same checks).
export type DataEntryPortfolio = {
    id: string;
    name: string;
    source: PortfolioSource;
    role: string;
    lastImport: { at: string; added: number; skipped: number } | null;
    rules: { action: string; type: ActionRules[string] }[];
    /** what the broker-numbers form lists: the Portfolio's symbols, else the basket in force */
    symbols: string[];
};

export default function DataEntryPanels({ portfolios }: { portfolios: DataEntryPortfolio[] }) {
    const t = useTranslations('LedgerPage');
    const tp = useTranslations('ProfilePage');
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const when = (iso: string) => new Date(iso).toLocaleString(locale, whenFormat(timeZone));
    const typed = portfolios.filter((p) => p.source !== 'ibkr_flex');
    return (
        <>
            {typed.map((p) => (
                <section key={p.id} id={`data-in-${p.id}`} className="flex flex-col gap-3" data-data-in={p.id}>
                    <h2 className="section-title mt-2 flex items-baseline gap-2 px-1">
                        {p.name}<span className="text-[12px] font-normal text-faint">{t(`sources.${p.source}`)}</span>
                    </h2>
                    <div className="grid items-start gap-3 xl:grid-cols-2">
                        {p.source === 'schwab_csv' && (
                            <div className="flex min-w-0 flex-col gap-3">
                                <Panel
                                    title={t('importTitle')}
                                    sub={p.lastImport ? t('lastImport', { time: when(p.lastImport.at), added: p.lastImport.added, skipped: p.lastImport.skipped }) : t('neverImported')}
                                    info={t('importHelp')}
                                    guide="schwab-import"
                                >
                                    <LedgerImport portfolioId={p.id} />
                                </Panel>
                                {p.rules.length > 0 && (
                                    <Panel title={t('rulesTitle')}>
                                        <ul className="row-list text-[13px]">
                                            {p.rules.map((rule) => (
                                                <li key={rule.action} className="flex justify-between px-3.5 py-2"><span>{rule.action}</span><span className="text-faint">{t(`types.${rule.type}`)}</span></li>
                                            ))}
                                        </ul>
                                    </Panel>
                                )}
                            </div>
                        )}
                        <Panel id={`statement-${p.id}`} title={t('statementTitle')} info={t('statementHelp')} guide="reconcile">
                            <StatementForm account={p.id} symbols={p.symbols} />
                        </Panel>
                    </div>
                </section>
            ))}
            <Panel id="manual-entry" title={t('manualTitle')} info={<><TipText>{t('manualSub')}</TipText><TipText>{tp('manualEntryInfo')}</TipText></>} guide="profile-data-in">
                <ManualEntryForm portfolios={portfolios.map((p) => ({ id: p.id, name: p.name }))} initial={portfolios.find((p) => p.role === 'etf')?.id} />
            </Panel>
        </>
    );
}
