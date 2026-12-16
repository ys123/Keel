import { getLocale, getTranslations } from 'next-intl/server';
import { formatDividendDate, type DividendSummary } from '@/lib/dividends';
import { formatPrice } from '@/lib/utils';

const FREQUENCY_KEY = { 52: 'freqWeekly', 12: 'freqMonthly', 4: 'freqQuarterly', 2: 'freqSemiAnnual', 1: 'freqAnnual' } as const;

const money = (amount: number, currency: string) => {
    // Distributions are often quoted to three decimals (0.584); prices to two
    try {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: amount < 10 ? 3 : 2 }).format(amount);
    } catch {
        return formatPrice(amount, currency);
    }
};
const pct = (value: number | null) => (value === null ? '—' : `${value.toFixed(2)}%`);

// Yield, trailing cash, frequency, last and next ex-date, then every payout of the last five years (scrolls)
export default async function DividendsCard({ summary }: { summary: DividendSummary }) {
    const [t, locale] = await Promise.all([getTranslations('StockPage'), getLocale()]);
    const { payouts, currency } = summary;

    if (payouts.length === 0) {
        return <p className="px-4 py-4 text-[13px] text-muted-foreground">{t('noDividends')}</p>;
    }

    const today = new Date().toISOString().slice(0, 10);
    const last = payouts.find((p) => p.exDate <= today);
    const hasPayDates = payouts.some((p) => p.payDate);
    const largest = Math.max(...payouts.map((p) => p.amount));
    const date = (iso: string) => formatDividendDate(iso, locale);

    const facts: { label: string; value: string; hint?: string }[] = [
        {
            label: t('ttmPaid'),
            value: summary.ttmCount ? `${money(summary.ttmAmount, currency)} · ${summary.ttmCount}×` : '—',
        },
        { label: t('frequency'), value: summary.frequency ? t(FREQUENCY_KEY[summary.frequency]) : '—' },
        {
            label: t('lastExDate'),
            value: last ? `${date(last.exDate)} · ${money(last.amount, currency)}` : '—',
            hint: last?.payDate ? t('paidOn', { date: date(last.payDate) }) : undefined,
        },
        {
            label: t('nextExDate'),
            value: summary.next
                ? summary.next.estimated ? t('nextExEstimated', { date: date(summary.next.date) }) : date(summary.next.date)
                : '—',
            hint: summary.next?.estimated ? t('estimatedHint') : summary.next?.amount ? money(summary.next.amount, currency) : undefined,
        },
    ];

    return (
        <div>
            <div className="flex items-end gap-6 px-4 pt-3 pb-2">
                <div>
                    <p className="text-[12px] text-faint">{t('ttmYield')}</p>
                    <p className="num text-2xl font-semibold text-foreground">{pct(summary.ttmYield)}</p>
                </div>
                <div>
                    <p className="text-[12px] text-faint">{t('forwardYield')}</p>
                    <p className="num text-lg font-semibold text-muted-foreground" title={t('forwardHint')}>{pct(summary.forwardYield)}</p>
                </div>
            </div>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 px-4 pb-3 text-[13px]">
                {facts.map((f) => (
                    <div key={f.label} className="min-w-0">
                        <dt className="text-[12px] text-faint">{f.label}</dt>
                        <dd className="num truncate font-medium text-foreground" title={f.hint}>{f.value}</dd>
                        {f.hint && <dd className="truncate text-[11px] text-faint">{f.hint}</dd>}
                    </div>
                ))}
            </dl>

            <div className="max-h-64 overflow-y-auto border-t border-line">
                <table className="w-full text-[12.5px]">
                    <thead className="sticky top-0 whitespace-nowrap bg-card text-faint">
                        <tr>
                            <th className="px-4 py-1.5 text-start font-medium">{t('historyExDate')}</th>
                            {hasPayDates && <th className="px-2 py-1.5 text-start font-medium">{t('historyPayDate')}</th>}
                            <th className="px-4 py-1.5 text-end font-medium">{t('historyAmount')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {payouts.map((p) => (
                            <tr key={p.exDate} className={p.exDate > today ? 'text-brand-ink' : undefined}>
                                <td className="num px-4 py-1 whitespace-nowrap">{formatDividendDate(p.exDate, locale, true)}</td>
                                {hasPayDates && <td className="num px-2 py-1 whitespace-nowrap text-muted-foreground">{p.payDate ? date(p.payDate) : '—'}</td>}
                                <td className="px-4 py-1">
                                    <div className="flex items-center justify-end gap-2">
                                        {/* A bar per payout shows how much a monthly option-income payout moves */}
                                        <span className="h-1.5 rounded-full bg-brand/40" style={{ width: `${Math.max(4, (p.amount / largest) * 64)}px` }} aria-hidden />
                                        <span className="num w-16 text-end text-foreground">{money(p.amount, currency)}</span>
                                    </div>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {!hasPayDates && (
                <p className="border-t border-line px-4 py-2 text-[11.5px] text-faint">{t('payDatesHint')}</p>
            )}
        </div>
    );
}
