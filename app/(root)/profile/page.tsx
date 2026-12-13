import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import ProfileHeader from "@/components/profile/ProfileHeader";
import { BrokerTab, DataTab, PlanTab, PortfolioTab, PrefsTab, SecurityTab } from "@/components/profile/ProfileSections";
import { ProfileHashRedirect, ProfileTabBar, ProfileTabPanel, ProfileTabsProvider } from "@/components/profile/ProfileTabs";
import { getSession } from "@/lib/better-auth/auth";
import { loadProfileTab } from "@/lib/profile-tab-data";
import { parseProfileTab, type ProfileTab } from "@/lib/profile-tabs";
import { SOURCE_CODE_URL } from "@/lib/constants";

export async function generateMetadata() {
    const t = await getTranslations('ProfilePage');
    return { title: `${t('metaTitle')} | OpenStock` };
}

const TabSkeleton = () => (
    <section className="hatch" aria-busy="true">
        <div className="card flex flex-col gap-3 p-5">
            {[0, 1, 2].map((i) => <span key={i} className="h-4 animate-pulse rounded-md bg-hover" style={{ width: `${80 - i * 15}%` }} />)}
        </div>
    </section>
);

// Only the open tab's data is read (R59)
async function TabContent({ tab, userId, bars, stock, portfolio }: { tab: ProfileTab; userId: string; bars?: string; stock?: string; portfolio?: string }) {
    const data = await loadProfileTab(tab, userId, { bars, stock, portfolio });
    switch (data.tab) {
        case 'plan': return <PlanTab data={data} />;
        case 'portfolio': return <PortfolioTab data={data} />;
        case 'broker': return <BrokerTab data={data} />;
        case 'data': return <DataTab data={data} />;
        case 'prefs': return <PrefsTab data={data} />;
        case 'security': return <SecurityTab data={data} />;
    }
}

export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ tab?: string; bars?: string; stock?: string; portfolio?: string }> }) {
    const session = await getSession();
    if (!session?.user) redirect('/sign-in');
    const { user } = session;
    const [t, params] = await Promise.all([getTranslations('ProfilePage'), searchParams]);
    const tab = parseProfileTab(params.tab);

    return (
        <>
            <ProfileHeader name={user.name} email={user.email} />

            <ProfileTabsProvider tab={tab}>
                <ProfileHashRedirect hasTabParam={params.tab !== undefined} tab={tab} />
                <ProfileTabBar />
                <ProfileTabPanel>
                    <Suspense key={tab} fallback={<TabSkeleton />}>
                        <TabContent tab={tab} userId={user.id} bars={params.bars} stock={params.stock} portfolio={params.portfolio} />
                    </Suspense>
                </ProfileTabPanel>
            </ProfileTabsProvider>

            {/* The chart library's licence (Apache-2.0, see THIRD_PARTY_NOTICES): its NOTICE and a link to
                tradingview.com on a page every user can open, in place of the logo on each chart. Under every tab. */}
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
