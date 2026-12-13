import { useTranslations } from 'next-intl';
import { KeyRound } from 'lucide-react';
import { TipText } from '@/components/ui/info-tip';
import Panel from '@/components/Panel';
import ProfileForm from '@/components/profile/ProfileForm';
import PasswordForm from '@/components/profile/PasswordForm';
import ApiKeysCard from '@/components/profile/ApiKeysCard';
import BrokerConnectionCard, { type LedgerSummary } from '@/components/profile/BrokerConnectionCard';
import DataSourcesCard from '@/components/profile/DataSourcesCard';
import FocusModeCard from '@/components/profile/FocusModeCard';
import PolicyCard from '@/components/profile/PolicyCard';
import SecEmailCard from '@/components/profile/SecEmailCard';
import FundingDayCard from '@/components/profile/FundingDayCard';
import WithholdingCard from '@/components/profile/WithholdingCard';
import type { ComponentProps } from 'react';
import type { MarketDataStatus } from '@/lib/market/data-status';
import type { IbkrStatus } from '@/lib/actions/ibkr.actions';
import type { PolicyState } from '@/lib/actions/policy.actions';
import type { FundingState } from '@/lib/actions/funding.actions';
import type { AuditRow } from '@/lib/audit';

export type ProfileData = {
    name: string;
    linked: string[]; // sign-in methods
    policy: PolicyState;
    funding: FundingState;
    withholding: number;
    ledger: LedgerSummary;
    ibkr: IbkrStatus;
    apiKeys: ComponentProps<typeof ApiKeysCard>['status'];
    marketData: MarketDataStatus;
    focusMode: ComponentProps<typeof FocusModeCard>['initial'];
    focusHidesMarket: boolean;
    secEmail: ComponentProps<typeof SecEmailCard>['initial'];
    /** Last five secret operations (R35) */
    audit: AuditRow[];
};

// Profile's two independent columns (R11, R16), one under the other on narrow screens. R52: left "buying plan" (policy →
// funding day and withholding rate → broker connection, then the one-line name card, which keeps the two columns'
// heights within B27); right "data and account" (API keys → data sources, side by side because the Tiingo plan
// decides which symbols are stored → SEC contact email → focus mode → sign-in methods → password). Each column stacks its own cards, so a tall card never leaves a gap beside a short one.
export default function ProfileColumns({ data }: { data: ProfileData }) {
    const t = useTranslations('ProfilePage');
    const tFunding = useTranslations('FundingDay');
    const tWithholding = useTranslations('Withholding');
    const tFocus = useTranslations('FocusMode');
    const tSec = useTranslations('SecEmail');
    const methodLabels: Record<string, string> = { credential: t('methodCredential'), google: 'Google', github: 'GitHub' };
    return (
        <div className="flex flex-col items-start gap-3 lg:flex-row">
            <div id="profile-left" className="flex w-full min-w-0 flex-col gap-3 lg:flex-[3]">
                <h2 className="section-title px-1">{t('columnPlan')}</h2>
                <Panel id="policy" title={t('policyTitle')} info={t('policySub')}>
                    <PolicyCard state={data.policy} />
                </Panel>
                <Panel id="funding-day" title={t('fundingTitle')} guide="profile-funding-day" info={<><TipText>{tFunding('help')}</TipText><TipText>{tWithholding('help')}</TipText></>}>
                    <FundingDayCard state={data.funding} />
                    <WithholdingCard initial={data.withholding} />
                </Panel>
                <Panel id="broker-connection" title={t('brokerConnectionTitle')} info={t('brokerConnectionSub')}>
                    <BrokerConnectionCard ledger={data.ledger} ibkr={data.ibkr} audit={data.audit} />
                </Panel>
                <Panel title={t('detailsTitle')} sub={t('detailsSub')}>
                    <ProfileForm initial={{ name: data.name }} />
                </Panel>
            </div>

            <div id="profile-right" className="flex w-full min-w-0 flex-col gap-3 lg:flex-[2] lg:max-w-[460px]">
                <h2 className="section-title px-1">{t('columnData')}</h2>
                <Panel id="api-keys" title={t('apiKeysTitle')} info={<><TipText>{t('apiKeysSub')}</TipText><TipText>{t('apiKeysInfo')}</TipText></>} guide="profile-api-keys">
                    <ApiKeysCard status={data.apiKeys} />
                </Panel>
                <Panel id="data-sources" title={t('dataSourcesTitle')} info={<><TipText>{t('dataSourcesSub')}</TipText><TipText>{t('dataSourcesInfo')}</TipText></>} guide="data-storage">
                    <DataSourcesCard status={data.marketData} />
                </Panel>
                <Panel id="sec-email" title={t('secEmailTitle')} info={tSec('help')} guide="profile-sec-email">
                    <SecEmailCard initial={data.secEmail} />
                </Panel>
                <Panel id="focus-mode" title={t('focusTitle')} info={tFocus('help')} guide="profile-focus-mode">
                    <FocusModeCard initial={data.focusMode} hidesMarket={data.focusHidesMarket} />
                </Panel>
                <Panel title={t('signInMethodsTitle')} info={t('signInMethodsSub')}>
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
                    <Panel title={t('passwordTitle')} sub={t('passwordSub')}>
                        <PasswordForm />
                    </Panel>
                )}
            </div>
        </div>
    );
}
