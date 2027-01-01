import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { profileHref } from '@/lib/profile-tabs';
import { ArrowUpRight, KeyRound } from 'lucide-react';
import InfoTip, { TipText } from '@/components/ui/info-tip';
import Panel from '@/components/Panel';
import PasswordForm from '@/components/profile/PasswordForm';
import ApiKeysCard from '@/components/profile/ApiKeysCard';
import BrokerConnectionCard, { type BrokerPortfolio, type LedgerSummary } from '@/components/profile/BrokerConnectionCard';
import DataSourcesCard from '@/components/profile/DataSourcesCard';
import FocusModeCard from '@/components/profile/FocusModeCard';
import PolicyCard from '@/components/profile/PolicyCard';
import TimeZoneCard from '@/components/profile/TimeZoneCard';
import SecEmailCard from '@/components/profile/SecEmailCard';
import FundingDayCard from '@/components/profile/FundingDayCard';
import WithholdingCard from '@/components/profile/WithholdingCard';
import MarketClosuresCard from '@/components/profile/MarketClosuresCard';
import StockPlansCard from '@/components/profile/StockPlansCard';
import PortfolioCard from '@/components/profile/PortfolioCard';
import DataEntryPanels, { type DataEntryPortfolio } from '@/components/profile/DataEntryPanels';
import type { PortfolioRow } from '@/lib/actions/portfolio.actions';
import type { StockPanel } from '@/lib/actions/stock-plan.actions';
import type { ComponentProps } from 'react';
import type { MarketDataStatus } from '@/lib/market/data-status';
import type { SchwabStatus } from '@/lib/secrets/schwab';
import type { IbkrStatus } from '@/lib/actions/ibkr.actions';
import type { PolicyState } from '@/lib/actions/policy.actions';
import type { FundingState } from '@/lib/actions/funding.actions';
import type { AuditRow } from '@/lib/audit';

/** Everything the tabs show, for tests and screenshots that render them all. */
export type ProfileData = {
    linked: string[];
    policy: PolicyState;
    funding: FundingState;
    withholding: number;
    stockPlans: StockPanel[];
    closures: string[];
    portfolios: PortfolioRow[];
    ledger: LedgerSummary;
    schwab: SchwabStatus;
    ibkr: IbkrStatus;
    apiKeys: ComponentProps<typeof ApiKeysCard>['status'];
    marketData: MarketDataStatus;
    focusMode: ComponentProps<typeof FocusModeCard>['initial'];
    focusHidesMarket: boolean;
    secEmail: ComponentProps<typeof SecEmailCard>['initial'];
    timeZone: { saved: string; fallback: string };
    audit: AuditRow[];
};

// R59: Profile's content, one component per horizontal tab (the two columns of R11/R16/R52 are gone). Every Panel keeps
// its id, so old anchors still find their block.

// R66: every setting is changed here; other pages show a read-only line with a link back (stock plans and extra
// closed days moved here from the stock page and the order card)
export function PlanTab({ data }: { data: { policy: PolicyState; funding: FundingState; withholding: number; stockPlans: StockPanel[]; closures: string[]; openStock?: string; accounts?: Record<'etf' | 'stock', { name: string; id: string } | null> } }) {
    const t = useTranslations('ProfilePage');
    const ui = useTranslations('ProfileUI');
    const tFunding = useTranslations('FundingDay');
    const tWithholding = useTranslations('Withholding');
    const tClosures = useTranslations('MarketClosures');
    const p = useTranslations('Portfolio');
    const portfolio = (role: 'etf' | 'stock') => {
        const row = data.accounts?.[role];
        return <Link className="profile-link" href={profileHref('portfolio', row ? { portfolio: row.id } : undefined)}>
            {p(`roles.${role}`)} · {row?.name ?? ui('unassigned')}<ArrowUpRight />
        </Link>;
    };
    return (
        <>
            <Panel id="policy" title={t('policyTitle')} action={portfolio('etf')} info={t('policySub')}>
                <PolicyCard key={data.policy.versions.at(-1)?.version ?? 'default'} state={data.policy} />
                <div className="profile-schedule">
                    <span className="flex items-center gap-1 font-semibold">{t('fundingTitle')}
                        <InfoTip label={t('fundingTitle')} guide="profile-funding-day"><TipText>{tFunding('help')}</TipText><TipText>{tWithholding('help')}</TipText></InfoTip>
                    </span>
                    <details id="funding-day" className="profile-disclosure">
                        <summary>
                            <span>{tFunding('inForce', { day: data.funding.current })}</span>
                            <span>{tWithholding('label')} <b>{Math.round(data.withholding * 100)}%</b></span>
                            <span className="text-brand-ink">{ui('adjust')}</span>
                        </summary>
                        <div className="profile-fields">
                            <FundingDayCard state={data.funding} />
                            <WithholdingCard initial={data.withholding} />
                        </div>
                    </details>
                    {data.funding.nextFrom && <p className="col-span-full text-xs text-warn">{tFunding('pending', { current: data.funding.current, next: data.funding.next, from: data.funding.nextFrom })}</p>}
                </div>
            </Panel>
            <Panel id="stock-plans" title={t('stockPlansTitle')} action={portfolio('stock')} info={t('stockPlansSub')} guide="profile-stock-plans">
                <StockPlansCard panels={data.stockPlans} open={data.openStock} />
            </Panel>
            <Panel>
                <details id="market-closures" className="profile-disclosure p-4">
                    <summary>{tClosures('title')} · {data.closures.length}</summary>
                    <p className="profile-row text-faint">{tClosures('help')}<InfoTip label={tClosures('title')} guide="profile-market-closures">{t('marketClosuresSub')}</InfoTip></p>
                    <MarketClosuresCard initial={data.closures} />
                </details>
            </Panel>
        </>
    );
}

// R60: the user's Portfolios: list on the left, the one picked on the right (edit, Cash Position, holdings)
export function PortfolioTab({ data }: { data: { portfolios: PortfolioRow[]; open?: string } }) {
    const t = useTranslations('Portfolio');
    return (
        <Panel id="portfolio" title={t('title')} info={t('sub')} guide="portfolio">
            <PortfolioCard portfolios={data.portfolios} open={data.open} />
        </Panel>
    );
}

export function BrokerTab({ data }: { data: { ledger: LedgerSummary; schwab: SchwabStatus; ibkr: IbkrStatus; audit: AuditRow[]; entry?: BrokerPortfolio[] } }) {
    return <BrokerConnectionCard ledger={data.ledger} schwab={data.schwab} ibkr={data.ibkr} audit={data.audit} entry={data.entry} />;
}

export function EntryTab({ data }: { data: { portfolios: DataEntryPortfolio[]; open?: string } }) {
    return <DataEntryPanels portfolios={data.portfolios} open={data.open} />;
}

// API keys | data sources side by side on wide screens (the Tiingo plan decides which symbols are stored)
export function DataTab({ data }: { data: { apiKeys: ComponentProps<typeof ApiKeysCard>['status']; marketData: MarketDataStatus; pull?: ComponentProps<typeof ApiKeysCard>['pull'] } }) {
    const t = useTranslations('ProfilePage');
    const ui = useTranslations('ProfileUI');
    return (
        <div className="flex flex-col gap-3" data-testid="data-tab">
            <Panel id="api-keys" title={t('dataSourcesTitle')} action={<span className="text-xs text-faint">{ui('configured', { count: data.apiKeys.providers.filter(row => row.source !== 'none' && row.source !== 'user-unreadable').length, total: data.apiKeys.providers.length })}</span>} info={<><TipText>{t('apiKeysSub')}</TipText><TipText>{t('apiKeysInfo')}</TipText></>} guide="profile-api-keys">
                <ApiKeysCard status={data.apiKeys} pull={data.pull} market={data.marketData} />
            </Panel>
            <Panel id="data-sources" title={ui('coverage')} info={<><TipText>{t('dataSourcesSub')}</TipText><TipText>{t('dataSourcesInfo')}</TipText></>} guide="data-storage">
                <DataSourcesCard status={data.marketData} />
            </Panel>
        </div>
    );
}

export function PrefsTab({ data }: { data: { focusMode: ComponentProps<typeof FocusModeCard>['initial']; focusHidesMarket: boolean; secEmail: ComponentProps<typeof SecEmailCard>['initial']; timeZone: { saved: string; fallback: string } } }) {
    const t = useTranslations('ProfilePage');
    const tFocus = useTranslations('FocusMode');
    const tSec = useTranslations('SecEmail');
    const tTz = useTranslations('TimeZone');
    return (
        <>
            <Panel id="focus-mode" title={t('focusTitle')} info={tFocus('help')} guide="profile-focus-mode">
                <FocusModeCard initial={data.focusMode} hidesMarket={data.focusHidesMarket} />
            </Panel>
            <Panel id="time-zone" title={t('timeZoneTitle')} info={tTz('help')} guide="profile-time-zone">
                <TimeZoneCard saved={data.timeZone.saved} fallback={data.timeZone.fallback} />
            </Panel>
            <Panel id="sec-email" title={t('secEmailTitle')} info={tSec('help')} guide="profile-sec-email">
                <SecEmailCard initial={data.secEmail} />
            </Panel>
        </>
    );
}

export function SecurityTab({ data }: { data: { linked: string[] } }) {
    const t = useTranslations('ProfilePage');
    const methodLabels: Record<string, string> = { credential: t('methodCredential'), google: 'Google', github: 'GitHub' };
    return (
        <>
            <Panel id="sign-in-methods" title={t('signInMethodsTitle')} info={t('signInMethodsSub')}>
                <ul className="row-list">
                    {data.linked.map((id) => (
                        <li key={id} className="flex items-center gap-3 px-3.5 py-3">
                            <span className="bento-ico"><KeyRound /></span>
                            <span className="flex-1 font-semibold">{methodLabels[id] ?? id}</span>
                            <span className="pill is-up">{t('connected')}</span>
                        </li>
                    ))}
                </ul>
            </Panel>
            {data.linked.includes('credential') && (
                <Panel id="password" title={t('passwordTitle')}>
                    <PasswordForm />
                </Panel>
            )}
        </>
    );
}
