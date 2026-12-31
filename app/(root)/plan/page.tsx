import { FinanceLink } from '@/components/finance/Workspace';
import { getTimeZone, getTranslations } from 'next-intl/server';
import { displayDay } from '@/lib/display-time';
import Calculator from '@/components/calculator/Calculator';
import StockOrders from '@/components/calculator/StockOrders';
import StockReviewCard from '@/components/StockReviewCard';
import { getStockReviews, getStockCards } from '@/lib/actions/stock-plan.actions';
import Panel from '@/components/Panel';
import EtfPreCheckCard from '@/components/etf/EtfPreCheckCard';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { readPolicyVersions } from '@/lib/policy-store';
import { basketOf, policyAt } from '@/lib/policy';
import { runEtfPreCheck } from '@/lib/etf-check-store';
import type { EtfPreCheck } from '@/lib/etf-check';

// R57: a pending policy version that adds ETFs shows their pre-add check again here, with the latest data
async function pendingChecks(): Promise<{ version: number; effectiveAt: string; checks: { symbol: string; check: EtfPreCheck | null }[] }[]> {
    try {
        const userId = await requireUserIdForRead();
        const { current, pending } = policyAt(await readPolicyVersions(userId), new Date());
        const inForce = new Set(current ? basketOf(current.settings) : []);
        return await Promise.all(pending.map(async (p) => ({
            version: p.version,
            effectiveAt: p.effectiveAt,
            checks: await Promise.all(basketOf(p.settings).filter((s) => !inForce.has(s)).map(async (symbol) => ({
                symbol, check: await runEtfPreCheck(userId, symbol, current?.settings ?? null).catch(() => null),
            }))),
        }))).then((rows) => rows.filter((r) => r.checks.length));
    } catch {
        return [];
    }
}

export async function generateMetadata() {
    const t = await getTranslations('Calculator');
    return { title: `${t('metaTitle')} | Keel` };
}

// This week's order: the ETF card on top, then one card per stock with a plan (R26)
export default async function PlanPage() {
    const timeZone = await getTimeZone();
    const f = await getTranslations('Finance');
    const [stocks, pending, reviews, t] = await Promise.all([getStockCards(), pendingChecks(), getStockReviews(), getTranslations('EtfPreCheck')]);
    return (
        <div className="finance-page plan-page">
            <header className="finance-header"><h1>{f('plan')}</h1>
                <div className="finance-inline"><FinanceLink href="/ledger">{f('seeLedger')}</FinanceLink>
                    <FinanceLink href="/performance">{f('seeReview')}</FinanceLink></div>
            </header>
            <Calculator />
            {pending.map((p) => (
                <Panel key={p.version} title={t('pendingTitle', { version: p.version })} sub={t('pendingSub', { date: displayDay(p.effectiveAt, timeZone) })} guide="etf-precheck">
                    <div className="flex flex-col gap-2 p-4" data-plan-precheck={p.version}>
                        {p.checks.map((c) => <EtfPreCheckCard key={c.symbol} symbol={c.symbol} initial={c.check} />)}
                    </div>
                </Panel>
            ))}
            {reviews.map(r => <div id={`review-${r.symbol}`} key={r.symbol}><StockReviewCard review={r} /></div>)}
            <StockOrders cards={stocks} />
        </div>
    );
}
