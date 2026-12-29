'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import Panel from '@/components/Panel';
import { TipText } from '@/components/ui/info-tip';
import StatementForm, { type StatementDraft } from '@/components/ledger/StatementForm';
import ManualEntryForm, { type ManualDraft } from '@/components/ledger/ManualEntryForm';
import ReconcileSummary from '@/components/ledger/ReconcileSummary';
import type { ReconcileResult } from '@/lib/ledger/derive';
import type { PortfolioRole, PortfolioSource } from '@/lib/portfolio-rules';
import { brokerImportHref, entryTarget, profileHref } from '@/lib/profile-tabs';
import { useProfileSwitch } from './ProfileTabs';

export type DataEntryPortfolio = {
    id: string; name: string; source: PortfolioSource; role: PortfolioRole;
    symbols: string[]; asOf?: string; reconcile: ReconcileResult | null;
};

export default function DataEntryPanels({ portfolios, open }: { portfolios: DataEntryPortfolio[]; open?: string }) {
    const t = useTranslations('LedgerPage');
    const tp = useTranslations('ProfilePage');
    const p = useTranslations('Portfolio');
    const ui = useTranslations('ProfileUI');
    const { account, choose } = useProfileSwitch();
    // Only persist fields while this tab is mounted. Never cache a confirmation dialog.
    const [manualDrafts] = useState(() => new Map<string, ManualDraft>());
    const [statementDrafts] = useState(() => new Map<string, StatementDraft>());
    const [hash, setHash] = useState('');
    const [closed, setClosed] = useState(false);
    useEffect(() => {
        const update = () => { setHash(window.location.hash.slice(1)); setClosed(false); };
        update();
        window.addEventListener('hashchange', update);
        window.addEventListener('popstate', update);
        return () => {
            window.removeEventListener('hashchange', update);
            window.removeEventListener('popstate', update);
        };
    }, [account, open]);
    const current = entryTarget(portfolios, account ?? open, hash);
    if (!current && portfolios.length) return <Panel>
        <div className="profile-row p-4" role="alert">
            <span>{ui('missingPortfolio')}</span>
            <Link href="/profile?tab=entry" className="profile-link">{t('manualPortfolio')}</Link>
        </div>
    </Panel>;
    if (!current) return <Link className="btn btn-ghost" href={profileHref('portfolio')}>{p('add')}</Link>;
    const { id, source, role, symbols, asOf, reconcile } = current;
    const auto = source === 'ibkr_flex';
    const statement = !auto && hash === `statement-${id}`;
    const ledger = `/ledger?account=${encodeURIComponent(id)}`;
    const select = (target: DataEntryPortfolio, showStatement: boolean) => {
        const anchor = showStatement && target.source !== 'ibkr_flex' ? `statement-${target.id}` : 'manual-entry';
        choose(target.id, anchor);
        setHash(anchor);
        setClosed(false);
    };
    const toggle = (isStatement: boolean, label: string) => {
        const expanded = !closed && isStatement === statement;
        return <button className="btn btn-ghost h-8" aria-expanded={expanded} aria-label={label}
            aria-controls={isStatement ? 'statement-fields' : 'manual-fields'}
            onClick={() => expanded ? setClosed(true) : select(current, isStatement)}>
            <ChevronDown className={expanded ? 'rotate-180' : ''} />
        </button>;
    };

    // Key the entire editor by account so a draft can never be posted to a different ledger.
    return <>
        <Panel>
            <div className="profile-row p-3.5">
                <label className="flex min-w-0 items-center gap-2">{p('title')}
                    <select data-testid="manual-portfolio" className="profile-select max-w-40" value={id}
                        onChange={e => select(portfolios.find(row => row.id === e.target.value)!, statement)}>
                        {portfolios.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
                    </select>
                </label>
                <span className="text-xs text-faint max-sm:order-last max-sm:w-full">{p(`roles.${role}`)} · {p(`sources.${source}`)} · USD</span>
                <Link className="profile-link ms-auto" href={ledger}>{ui('ledger')}<ArrowUpRight /></Link>
            </div>
        </Panel>
        <Panel id="manual-entry" title={t('manualTitle')} info={<><TipText>{t('manualSub')}</TipText><TipText>{tp('manualEntryInfo')}</TipText></>} guide="profile-data-in"
            action={toggle(false, t('manualTitle'))}>
            <div id="manual-fields" hidden={closed || statement}>
                <ManualEntryForm key={id} drafts={manualDrafts} portfolios={[current]} initial={id} />
            </div>
        </Panel>
        <Panel id={`statement-${id}`} title={t('statementTitle')} info={t('statementHelp')} guide="reconcile"
            action={<div className="profile-row">{asOf && <Link className="profile-link" href={ledger + '#reconcile-' + id}>{asOf} · {reconcile ? t(reconcile.ok ? 'reconcileOk' : 'reconcileBad') : ui('ledger')}</Link>}
                {!auto && toggle(true, t('statementTitle'))}</div>}>
            {auto ? <div className="profile-row justify-between p-4">
                <span className="text-faint">{ui('autoStatement')}</span><Link className="profile-link" href={brokerImportHref(id, source)}>{ui('sync')}</Link>
            </div> : <div id="statement-fields" hidden={closed || !statement}>
                <StatementForm key={id} drafts={statementDrafts} account={id} symbols={symbols} />
                {reconcile && <div className="border-t border-border" aria-live="polite">
                    <ReconcileSummary r={reconcile} broker={current.name} asOf={asOf} auto={false} />
                </div>}
            </div>}
        </Panel>
    </>;
}
