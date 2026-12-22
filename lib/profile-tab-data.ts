import 'server-only';
// R59: Profile reads only what the open tab shows (it used to read twelve things for one page).

import { headers } from 'next/headers';
import { getDisplayTimeZoneSetting } from '@/lib/actions/display-time.actions';
import { auth } from '@/lib/better-auth/auth';
import { getFundingState } from '@/lib/actions/funding.actions';
import { getWithholdingRate } from '@/lib/actions/chart.actions';
import { getSecContactEmail } from '@/lib/actions/events.actions';
import { getPolicyState } from '@/lib/actions/policy.actions';
import { getStockPlanPanels } from '@/lib/actions/stock-plan.actions';
import { getMarketClosures } from '@/lib/actions/market-closures.actions';
import { getFocusHidesMarket, getFocusMode } from '@/lib/actions/behavior.actions';
import { getApiKeyStatus } from '@/lib/actions/api-keys.actions';
import { getPullStatus } from '@/lib/actions/pull.actions';
import { getMarketDataStatus } from '@/lib/market/data-status';
import { getLedgerSummary, getLedgers, type LedgerView } from '@/lib/actions/ledger.actions';
import { basketInForce } from '@/lib/market/is-fund';
import type { DataEntryPortfolio } from '@/components/profile/DataEntryPanels';
import { getPortfolioTab } from '@/lib/actions/portfolio.actions';
import { getIbkrStatus, getSecretAudit } from '@/lib/actions/ibkr.actions';
import type { ProfileTab } from '@/lib/profile-tabs';

export async function loadPlanTab(openStock?: string) {
    const [policy, funding, withholding, stockPlans, closures] = await Promise.all([
        getPolicyState(), getFundingState(), getWithholdingRate(), getStockPlanPanels(), getMarketClosures(),
    ]);
    return { policy, funding, withholding, stockPlans, closures, ...(openStock ? { openStock: openStock.toUpperCase().slice(0, 10) } : {}) };
}
export async function loadPortfolioTab(open?: string) {
    const portfolios = await getPortfolioTab();
    return { portfolios, ...(open ? { open: open.slice(0, 32) } : {}) };
}
/** getLedgerSummary's answer from ledgers already read: the CSV-imported Portfolio's (the ETF one when several). */
export function summaryOf(ledgers: readonly Pick<LedgerView, 'account' | 'portfolio' | 'lastImport' | 'reconcile' | 'statement'>[]) {
    const csv = ledgers.find((v) => v.portfolio.source === 'schwab_csv' && v.portfolio.role === 'etf') ?? ledgers.find((v) => v.portfolio.source === 'schwab_csv') ?? ledgers[0];
    if (!csv) return { lastImportAt: null, reconciled: null, lastReconciledAsOf: null };
    return { lastImportAt: csv.lastImport?.at ?? null, reconciled: csv.reconcile ? csv.reconcile.ok : null, lastReconciledAsOf: csv.statement?.asOf ?? null, account: csv.account };
}
// Backlog 2026-12-16: data comes in here (CSV import, rules, broker numbers, hand-entered rows), /ledger only shows it
export async function loadBrokerTab() {
    const [ibkr, audit, ledgers, basket] = await Promise.all([
        getIbkrStatus(), getSecretAudit(), getLedgers().catch(() => null), basketInForce().catch(() => [] as string[]),
    ]);
    // the summary is read from the same ledgers (getLedgerSummary would read the CSV Portfolio's ledger a second time)
    const ledger = ledgers ? summaryOf(ledgers) : await getLedgerSummary();
    const entry: DataEntryPortfolio[] = (ledgers ?? []).map((v) => {
        const symbols = Object.keys(v.holdings.positions).sort();
        return {
            id: v.account, name: v.portfolio.name, source: v.portfolio.source, role: v.portfolio.role,
            lastImport: v.lastImport ? { at: v.lastImport.at, added: v.lastImport.added, skipped: v.lastImport.skipped } : null,
            rules: v.rules,
            symbols: symbols.length ? symbols : basket,
        };
    });
    return { ledger, ibkr, audit, entry };
}
// R62: `bars` opens the stored-bars table on a filter (the Overview's "stale" link opens it on problems)
export async function loadDataTab(userId: string, bars?: string) {
    const [apiKeys, marketData, pull] = await Promise.all([getApiKeyStatus(), getMarketDataStatus(userId, { filter: bars }), getPullStatus()]);
    return { apiKeys, marketData, pull };
}
export async function loadPrefsTab() {
    const [focusMode, focusHidesMarket, secEmail, timeZone] = await Promise.all([getFocusMode(), getFocusHidesMarket(), getSecContactEmail(), getDisplayTimeZoneSetting()]);
    return { focusMode, focusHidesMarket, secEmail, timeZone };
}
export async function loadSecurityTab() {
    const accounts = await auth.api.listUserAccounts({ headers: await headers() }).catch(() => []);
    return { linked: [...new Set(accounts.map((a: { providerId: string }) => a.providerId))] };
}

export type ProfileTabData =
    | ({ tab: 'plan' } & Awaited<ReturnType<typeof loadPlanTab>>)
    | ({ tab: 'portfolio' } & Awaited<ReturnType<typeof loadPortfolioTab>>)
    | ({ tab: 'broker' } & Awaited<ReturnType<typeof loadBrokerTab>>)
    | ({ tab: 'data' } & Awaited<ReturnType<typeof loadDataTab>>)
    | ({ tab: 'prefs' } & Awaited<ReturnType<typeof loadPrefsTab>>)
    | ({ tab: 'security' } & Awaited<ReturnType<typeof loadSecurityTab>>);

export async function loadProfileTab(tab: ProfileTab, userId: string, opts: { bars?: string; stock?: string; portfolio?: string } = {}): Promise<ProfileTabData> {
    switch (tab) {
        case 'plan': return { tab, ...(await loadPlanTab(opts.stock)) };
        case 'portfolio': return { tab, ...(await loadPortfolioTab(opts.portfolio)) };
        case 'broker': return { tab, ...(await loadBrokerTab()) };
        case 'data': return { tab, ...(await loadDataTab(userId, opts.bars)) };
        case 'prefs': return { tab, ...(await loadPrefsTab()) };
        case 'security': return { tab, ...(await loadSecurityTab()) };
    }
}
