import Link from 'next/link';
import { useLocale, useTranslations, useTimeZone } from 'next-intl';
import type { StockPanel } from '@/lib/actions/stock-plan.actions';
import { boughtCount } from '@/lib/stock-plan';
import { whenFormat } from '@/lib/display-time';

const usd = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

// R26 "my plan" on a stock's page. R66: read-only here: the plan (loss budget, buys made, start week), its versions
// cooling off and the reason card's version with two lines of it; changes are made in Profile → plan → stock plans,
// where they still go through the cooling-off period and the version history. Nothing here says whether to buy or sell.
export default function StockPlanPanel({ panel }: { panel: StockPanel }) {
    const t = useTranslations('StockPlan');
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    if (panel.isFund) return <p className="p-4 text-[13px] text-faint">{t('isFund')}</p>;
    const when = (iso: string) => new Date(iso).toLocaleString(locale, whenFormat(timeZone));
    const { plan } = panel;
    const reason = panel.reasons.at(-1) ?? null;
    const bought = boughtCount(panel.status);
    const href = `/profile?tab=plan&stock=${encodeURIComponent(panel.symbol)}#stock-plans`;
    return (
        <div className="flex flex-col gap-2 p-4 text-[13px]" data-testid="stock-plan-summary">
            <p>
                {plan ? t('planInForce', { budget: usd(plan.lossBudgetCents), cap: usd(plan.lossBudgetCents * 2), buys: plan.totalBuys, start: plan.startWeek }) : t('planNone')}
                {plan && bought !== null ? ` ${t('summaryBought', { n: bought, total: plan.totalBuys })}` : ''}
            </p>
            {panel.pending.map((p) => (
                <p key={p.version} className="text-down">{p.plan ? t('planPending', { version: p.version, date: when(p.effectiveAt), budget: usd(p.plan.lossBudgetCents), buys: p.plan.totalBuys }) : t('planPendingRemove', { version: p.version, date: when(p.effectiveAt) })}</p>
            ))}
            {reason ? (
                <div className="flex flex-col gap-0.5" data-reason-version={reason.version}>
                    <p><b>{t('reasonTitle')} · v{reason.version}</b></p>
                    <p className="line-clamp-1 text-faint" dir="auto">{reason.why}</p>
                    <p className="line-clamp-1 text-faint" dir="auto">{reason.invalidators.map((x, i) => `${i + 1}. ${x}`).join('  ')}</p>
                </div>
            ) : <p className="text-faint">{t('reasonNone')}</p>}
            <Link href={href} className="self-start underline" data-testid="stock-plan-edit">{t('editInProfile')}</Link>
        </div>
    );
}
