import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import ProfileColumns from "@/components/profile/ProfileColumns";
import ProfileHeader from "@/components/profile/ProfileHeader";
import { getFundingState } from "@/lib/actions/funding.actions";
import { getWithholdingRate } from "@/lib/actions/chart.actions";
import { getSecContactEmail } from "@/lib/actions/events.actions";
import { getPolicyState } from "@/lib/actions/policy.actions";
import { getFocusHidesMarket, getFocusMode } from "@/lib/actions/behavior.actions";
import { auth, getSession } from "@/lib/better-auth/auth";
import { getApiKeyStatus } from "@/lib/actions/api-keys.actions";
import { getMarketDataStatus } from "@/lib/market/data-status";
import { getLedgerSummary } from "@/lib/actions/ledger.actions";
import { getIbkrStatus, getSecretAudit } from "@/lib/actions/ibkr.actions";
import { SOURCE_CODE_URL } from "@/lib/constants";

export async function generateMetadata() {
    const t = await getTranslations('ProfilePage');
    return { title: `${t('metaTitle')} | OpenStock` };
}

export default async function ProfilePage() {
    const session = await getSession();
    if (!session?.user) redirect('/sign-in');
    const { user } = session;
    const t = await getTranslations('ProfilePage');

    const [accounts, apiKeyStatus, marketDataStatus, ledgerSummary, focusMode, policy, secEmail, funding, ibkr, withholding, focusHidesMarket, audit] = await Promise.all([
        auth.api.listUserAccounts({ headers: await headers() }).catch(() => []),
        getApiKeyStatus(),
        getMarketDataStatus(user.id),
        getLedgerSummary(),
        getFocusMode(),
        getPolicyState(),
        getSecContactEmail(),
        getFundingState(),
        getIbkrStatus(),
        getWithholdingRate(),
        getFocusHidesMarket(),
        getSecretAudit(),
    ]);
    const linked = new Set(accounts.map((a: { providerId: string }) => a.providerId));

    return (
        <>
            <ProfileHeader name={user.name} email={user.email} />

            <ProfileColumns data={{
                name: user.name, linked: [...linked], policy, funding, withholding, ledger: ledgerSummary, ibkr,
                apiKeys: apiKeyStatus, marketData: marketDataStatus, focusMode, focusHidesMarket, secEmail, audit,
            }} />

            {/* The chart library's licence (Apache-2.0, see THIRD_PARTY_NOTICES): its NOTICE and a link to
                tradingview.com on a page every user can open, in place of the logo on each chart */}
            <p className="px-1 pb-2 text-[11.5px] text-faint" data-chart-credit>
                {t('chartCredit')} <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer" className="underline">TradingView Lightweight Charts™</a>
                {' · '}Copyright (с) 2025 TradingView, Inc.
            </p>
            {/* AGPL-3.0 (R35): the source of this instance, on a page every user can open (the sidebar line stays removed) */}
            <p className="px-1 pb-2 text-[11.5px] text-faint" data-source-link>
                {t('basedOn')} · AGPL-3.0 · <a href={SOURCE_CODE_URL} target="_blank" rel="noopener noreferrer" className="underline">{t('sourceCode')}</a>
            </p>
        </>
    );
}
