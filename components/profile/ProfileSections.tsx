import { useTranslations } from 'next-intl';
import { KeyRound } from 'lucide-react';
import { TipText } from '@/components/ui/info-tip';
import Panel from '@/components/Panel';
import PasswordForm from '@/components/profile/PasswordForm';
import ApiKeysCard from '@/components/profile/ApiKeysCard';
import BrokerConnectionCard, { type LedgerSummary } from '@/components/profile/BrokerConnectionCard';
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
export function PlanTab({ data }: { data: { policy: PolicyState; funding: FundingState; withholding: number; stockPlans: StockPanel[]; closures: string[]; openStock?: string } }) {
    const t = useTranslations('ProfilePage');
    const tFunding = useTranslations('FundingDay');
    const tWithholding = useTranslations('Withholding');
    const tClosures = useTranslations('MarketClosures');
    return (
        <>
            <Panel id="policy" title={t('policyTitle')} info={t('policySub')}>
                <PolicyCard state={data.policy} />
            </Panel>
            <Panel id="funding-day" title={t('fundingTitle')} guide="profile-funding-day" info={<><TipText>{tFunding('help')}</TipText><TipText>{tWithholding('help')}</TipText></>}>
                <FundingDayCard state={data.funding} />
                <WithholdingCard initial={data.withholding} />
            </Panel>
            <Panel id="stock-plans" title={t('stockPlansTitle')} info={t('stockPlansSub')} guide="profile-stock-plans">
                <StockPlansCard panels={data.stockPlans} open={data.openStock} />
            </Panel>
            <Panel id="market-closures" title={tClosures('title')} info={t('marketClosuresSub')} guide="profile-market-closures">
                <MarketClosuresCard initial={data.closures} />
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

// Backlog 2026-12-16: the brokers (IBKR token, pull now, XML upload), then each Portfolio's own way in (Schwab CSV
// import and rules, the numbers the broker shows) and hand-entered rows. /ledger only shows the result.
export function BrokerTab({ data }: { data: { ledger: LedgerSummary; ibkr: IbkrStatus; audit: AuditRow[]; entry?: DataEntryPortfolio[] } }) {
    const t = useTranslations('ProfilePage');
    return (
        <>
            <Panel id="broker-connection" title={t('brokerConnectionTitle')} info={t('brokerConnectionSub')}>
                <BrokerConnectionCard ledger={data.ledger} ibkr={data.ibkr} audit={data.audit} />
            </Panel>
            <DataEntryPanels portfolios={data.entry ?? []} />
        </>
    );
}

// API keys | data sources side by side on wide screens (the Tiingo plan decides which symbols are stored)
export function DataTab({ data }: { data: { apiKeys: ComponentProps<typeof ApiKeysCard>['status']; marketData: MarketDataStatus; pull?: ComponentProps<typeof ApiKeysCard>['pull'] } }) {
    const t = useTranslations('ProfilePage');
    // API keys above data sources, both full width (user decision 2026-12-13: not side by side)
    return (
        <div className="flex flex-col gap-3" data-testid="data-tab">
            <Panel id="api-keys" title={t('apiKeysTitle')} info={<><TipText>{t('apiKeysSub')}</TipText><TipText>{t('apiKeysInfo')}</TipText></>} guide="profile-api-keys">
                <ApiKeysCard status={data.apiKeys} pull={data.pull} />
            </Panel>
            <Panel id="data-sources" title={t('dataSourcesTitle')} info={<><TipText>{t('dataSourcesSub')}</TipText><TipText>{t('dataSourcesInfo')}</TipText></>} guide="data-storage">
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
                <Panel id="password" title={t('passwordTitle')} sub={t('passwordSub')}>
                    <PasswordForm />
                </Panel>
            )}
        </>
    );
}
