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
import { portfolioByRole } from '@/lib/portfolio';
import { getPortfolioTab } from '@/lib/actions/portfolio.actions';
import { ibkrPortfolioId } from '@/lib/ibkr/sync';
import { getSchwabStatus } from '@/lib/secrets/schwab';
import { getIbkrStatus, getSecretAudit } from '@/lib/actions/ibkr.actions';
import type { ProfileTab } from '@/lib/profile-tabs';

export async function loadPlanTab(userId: string, openStock?: string) {
    const account = async (role: 'etf' | 'stock') => {
        const row = await portfolioByRole(userId, role);
        return row ? { id: row.id, name: row.name } : null;
    };
    const [policy, funding, withholding, stockPlans, closures, etf, stock] = await Promise.all([
        getPolicyState(), getFundingState(), getWithholdingRate(), getStockPlanPanels(), getMarketClosures(), account('etf'), account('stock'),
    ]);
    return { policy, funding, withholding, stockPlans, closures, accounts: { etf, stock }, ...(typeof openStock === 'string' && openStock ? { openStock: openStock.toUpperCase().slice(0, 10) } : {}) };
}
export async function loadPortfolioTab(open?: string) {
    const portfolios = await getPortfolioTab();
    return { portfolios, ...(typeof open === 'string' && open ? { open: open.slice(0, 32) } : {}) };
}
/** getLedgerSummary's answer from ledgers already read: the CSV-imported Portfolio's (the ETF one when several). */
export function summaryOf(ledgers: readonly Pick<LedgerView, 'account' | 'portfolio' | 'lastImport' | 'reconcile' | 'statement'>[]) {
    const csv = ledgers.find((v) => v.portfolio.source === 'schwab_csv' && v.portfolio.role === 'etf') ?? ledgers.find((v) => v.portfolio.source === 'schwab_csv') ?? ledgers[0];
    if (!csv) return { lastImportAt: null, reconciled: null, lastReconciledAsOf: null };
    return { lastImportAt: csv.lastImport?.at ?? null, reconciled: csv.reconcile ? csv.reconcile.ok : null, lastReconciledAsOf: csv.statement?.asOf ?? null, account: csv.account };
}
// Keep the displayed Flex destination and follow-up links in sync with the actual import target.
export async function loadBrokerTab(userId: string) {
    const [schwab, ibkr, audit, ledgers, flexId] = await Promise.all([
        getSchwabStatus(userId), getIbkrStatus(), getSecretAudit(), getLedgers().catch(() => null), ibkrPortfolioId(userId).catch(() => null),
    ]);
    // the summary is read from the same ledgers (getLedgerSummary would read the CSV Portfolio's ledger a second time)
    const ledger = ledgers ? summaryOf(ledgers) : await getLedgerSummary();
    const entry = (ledgers ?? []).map(v => ({
        id: v.account, name: v.portfolio.name, source: v.portfolio.source, role: v.portfolio.role,
        lastImport: v.lastImport && { at: v.lastImport.at, added: v.lastImport.added, skipped: v.lastImport.skipped },
        syncTarget: v.account === flexId, rules: v.rules, asOf: v.statement?.asOf, matched: v.reconcile?.ok,
    }));
    return { ledger, schwab, ibkr, audit, entry };
}

export async function loadEntryTab(open?: string) {
    const ledgers = await getLedgers();
    const needsBasket = ledgers.some(v => v.portfolio.source !== 'ibkr_flex' && !Object.keys(v.holdings.positions).length);
    const basket = needsBasket ? await basketInForce().catch(() => [] as string[]) : [];
    const portfolios: DataEntryPortfolio[] = ledgers.map(v => {
        const symbols = Object.keys(v.holdings.positions).sort();
        return {
            id: v.account, name: v.portfolio.name, source: v.portfolio.source, role: v.portfolio.role,
            symbols: symbols.length ? symbols : basket, asOf: v.statement?.asOf, reconcile: v.reconcile,
        };
    });
    return { portfolios, open: typeof open === 'string' ? open : undefined };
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
    | ({ tab: 'entry' } & Awaited<ReturnType<typeof loadEntryTab>>)
    | ({ tab: 'data' } & Awaited<ReturnType<typeof loadDataTab>>)
    | ({ tab: 'prefs' } & Awaited<ReturnType<typeof loadPrefsTab>>)
    | ({ tab: 'security' } & Awaited<ReturnType<typeof loadSecurityTab>>);

export async function loadProfileTab(tab: ProfileTab, userId: string, opts: { bars?: string; stock?: string; portfolio?: string } = {}): Promise<ProfileTabData> {
    switch (tab) {
        case 'plan': return { tab, ...(await loadPlanTab(userId, opts.stock)) };
        case 'portfolio': return { tab, ...(await loadPortfolioTab(opts.portfolio)) };
        case 'broker': return { tab, ...(await loadBrokerTab(userId)) };
        case 'entry': return { tab, ...(await loadEntryTab(opts.portfolio)) };
        case 'data': return { tab, ...(await loadDataTab(userId, opts.bars)) };
        case 'prefs': return { tab, ...(await loadPrefsTab()) };
        case 'security': return { tab, ...(await loadSecurityTab()) };
    }
}
