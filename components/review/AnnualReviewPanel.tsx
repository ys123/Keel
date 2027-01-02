import { getTranslations } from 'next-intl/server';
import Panel from '@/components/Panel';
import { TipText } from '@/components/ui/info-tip';
import type { AnnualReview, Scope } from '@/lib/review/annual';
import { ValuationNote } from '@/components/review/ReviewOverview';
import type { ValuationNotes } from '@/lib/valuation-check';
import { fixedText } from '@/lib/ledger/money';

const pct = (x: number | null | undefined) => (x == null ? '—' : `${x > 0 && fixedText(x * 100) !== '0.00' ? '+' : ''}${fixedText(x * 100)}%`);
const money = (c: number | null) => (c === null ? '—' : `$${(Math.abs(c) < 0.5 ? 0 : c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

// /performance → "Each year" (R37): XIRR per account and together, money in, year-end value, distributions after
// withholding, sells with their reasons. Formulas: lib/review/annual.ts, lib/review/xirr.ts.
export default async function AnnualReviewPanel({ review, valuation }: { review: AnnualReview | null; valuation?: ValuationNotes | null }) {
    const t = await getTranslations('Performance');
    // R60: a column per Portfolio, by its name, and all together
    const scopes: Scope[] = review?.scopes ?? ['all'];
    const label = (s: Scope) => (s === 'all' ? t('scopes.all') : review?.names?.[s] ?? s);
    const years = review?.years ?? [];
    return (
        <Panel id="annual-review-panel" title={t('yearTitle')} sub={t('yearSub', { date: review?.valuationDate ?? '—' })} info={<><TipText>{t('yearInfo')}</TipText><TipText>{t('yearHow')}</TipText><TipText>{t('year1042')}</TipText><TipText>{t('yearReinvestedHelp')}</TipText></>} guide="xirr">
            <ValuationNote valuation={valuation} />
            {years.length === 0 ? <p className="p-4 text-[13px] text-faint">{t('yearNone')}</p> : (
                <div className="overflow-x-auto">
                    <table className="w-full min-w-[960px] text-[13px] tabular-nums" data-annual-review>
                        <thead className="whitespace-nowrap text-[12px] text-faint">
                            <tr>
                                <th className="px-3.5 py-2 text-start font-medium">{t('year')}</th>
                                {scopes.map((s) => <th key={s} className="px-3.5 py-2 text-end font-medium">{t('yearXirr', { scope: label(s) })}</th>)}
                                <th className="px-3.5 py-2 text-end font-medium">{t('yearDeposits')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('yearEnd')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('yearDistGross')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('yearWithheld')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('yearWithheldRate')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('yearDistributions')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('yearReinvested')}</th>
                                <th className="px-3.5 py-2 text-start font-medium">{t('yearSells')}</th>
                            </tr>
                            <tr className="border-t border-line font-semibold" data-since-open>
                                <td className="px-3.5 py-2">{t('sinceOpen')}</td>
                                {scopes.map((s) => <td key={s} className="px-3.5 py-2 text-end">{pct(review?.sinceOpen[s]?.xirr)}</td>)}
                                <td className="px-3.5 py-2" colSpan={8} />
                            </tr>
                        </thead>
                        <tbody>
                            {years.map((y) => (
                                <tr key={y.year} className="border-t border-line align-top" data-year={y.year}>
                                    <td className="px-3.5 py-2">{y.year}{y.ytd && <div className="text-[11.5px] text-faint">{t('ytd')}</div>}</td>
                                    {scopes.map((s) => <td key={s} className="px-3.5 py-2 text-end">{pct(y.xirr[s])}</td>)}
                                    <td className="px-3.5 py-2 text-end">{money(y.depositsCents)}</td>
                                    <td className="px-3.5 py-2 text-end">{money(y.endValueCents)}</td>
                                    <td className="px-3.5 py-2 text-end" data-dist-gross>{money(y.distributionsGrossCents)}</td>
                                    <td className="px-3.5 py-2 text-end" data-withheld>{money(y.withheldCents)}</td>
                                    <td className="px-3.5 py-2 text-end" data-withheld-rate>{y.withheldRate === null ? '—' : `${fixedText(y.withheldRate * 100, 1)}%`}</td>
                                    <td className="px-3.5 py-2 text-end">{money(y.distributionsNetCents)}</td>
                                    <td className="px-3.5 py-2 text-end" data-reinvested>{money(y.reinvestedCents ?? null)}{y.reinvestmentCount ? <span className="block text-faint text-[11px]">{t('yearReinvestmentCount', { n: y.reinvestmentCount })}</span> : null}</td>
                                    <td className="px-3.5 py-2">
                                        {y.sells.length === 0 ? <span className="text-faint">0</span> : (
                                            <>
                                                {y.sells.length}
                                                <ul className="text-[11.5px] text-faint">
                                                    {y.sells.map((s, i) => <li key={i} dir="auto">{s.date} <span className="mono">{s.symbol}</span> × {s.qty}{s.reason ? `：${s.reason}` : ''}</li>)}
                                                </ul>
                                            </>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </Panel>
    );
}
