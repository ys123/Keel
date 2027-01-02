import Link from 'next/link';
import { unresolvedCost } from '@/lib/review/overview';
import { getTranslations } from 'next-intl/server';
import InfoTip, { TipText } from '@/components/ui/info-tip';
import type { FillQualityView } from '@/lib/review/store';
import type { MissedBuy, QualityRow } from '@/lib/review/fill-quality';
import { fixedText } from '@/lib/ledger/money';

const pct = (x: number | null) => (x === null ? '—' : `${fixedText(Math.abs(x)) === '0.00' ? '' : x > 0 ? '+' : '−'}${fixedText(Math.abs(x))}%`);
const money = (c: number | null) => (c === null ? '—' : `${c === 0 ? '' : c > 0 ? '+' : '−'}$${fixedText(Math.abs(c) / 100)}`);
const dollars = (c: number | null) => (c === null ? '—' : fixedText(c / 100));

type Line = { date: string; fill?: QualityRow; missed?: MissedBuy };

// R56: /performance → "Each cycle" → fill quality. Every buy fill against its day's open, typical price and (Power) IEX
// average, the recomputed limit, and the planned buys that did not fill with what that cost. Describes only: no line
// says what to do next time. Formulas: lib/review/fill-quality.ts.
export default async function FillQualityTable({ view }: { view: FillQualityView | null }) {
    const t = await getTranslations('Performance');
    if (!view || (!view.rows.length && !view.missed.length)) return null;
    const total = view.total;
    const unresolved = unresolvedCost(view);
    const pending = new Set(view.missed.filter(m => !view.checked?.includes(m.date) || m.status !== 'done').map(m => view.cycleOf[m.date]));
    return (
        <div className="border-t border-line" data-fill-quality>
            <div className="flex items-center gap-1.5 px-3.5 pt-3 text-[13px] font-semibold">
                {t('qualityTitle')}
                <InfoTip label={t('qualityTitle')} guide="fill-quality">
                    <TipText>{t('qualityInfo')}</TipText>
                    <TipText>{view.iex ? t('qualityIexOn') : t('qualityIexOff')}</TipText>
                </InfoTip>
            </div>
            <div className="overflow-x-auto">
                <table className="w-full min-w-[860px] text-[13px] tabular-nums">
                    <thead className="whitespace-nowrap text-[12px] text-faint">
                        <tr>
                            <th className="px-3.5 py-2 text-start font-medium">{t('qualityDate')}</th>
                            <th className="px-3.5 py-2 text-start font-medium">{t('cycleSymbol')}</th>
                            <th className="px-3.5 py-2 text-end font-medium">{t('qualityPrice')}</th>
                            <th className="px-3.5 py-2 text-end font-medium">{t('qualityVsOpen')}</th>
                            <th className="px-3.5 py-2 text-end font-medium">{t('qualityVsTypical')}</th>
                            <th className="px-3.5 py-2 text-end font-medium">{t('qualityVsIex')}</th>
                            <th className="px-3.5 py-2 text-end font-medium">{t('qualityLimit')}</th>
                            <th className="px-3.5 py-2 text-end font-medium">{t('qualityEffect')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {view.cycles.map((c) => {
                            const lines: Line[] = [
                                ...view.rows.filter((r) => cycleOfRow(view, r.date) === c.key).map((r) => ({ date: r.date, fill: r })),
                                ...view.missed.filter((m) => cycleOfRow(view, m.date) === c.key).map((m) => ({ date: m.date, missed: m })),
                            ].sort((a, b) => b.date.localeCompare(a.date));
                            return [
                                <tr key={`h-${c.key}`} className="border-t border-line bg-hover/40 text-[12px]" data-quality-cycle={c.key}>
                                    <td className="px-3.5 py-1.5 font-semibold" colSpan={4}>{c.key}
                                        {(() => { const ws = (view.windows ?? []).filter(w => cycleOfRow(view, w.date) === c.key);
                                            return ws.length ? <span className="ms-1.5 font-normal text-faint">{ws[0].date} – {ws[ws.length - 1].end}</span> : null; })()}
                                    </td>
                                    <td className="px-3.5 py-1.5 text-end text-faint" colSpan={4}>
                                        {/* Three scopes, never mixed (D2/B-13): ended windows with their own money,
                                            every counted fill in the cycle, and the still-open week apart. */}
                                        <div data-quality-ended>{t('qualityCycleLine', { filled: c.filledWindows, planned: c.planned, savings: money(c.endedSavingsCents), savingsFills: c.endedSavingsFills, missed: money(pending.has(c.key) ? null : c.missedCents), net: money(pending.has(c.key) || !c.counted ? null : c.endedNetCents) })}</div>
                                        <div data-quality-all>{t('qualityCycleAllLine', { fills: c.savingsFills, savings: money(c.savingsCents) })}</div>
                                        {c.openFills > 0 && <div data-quality-open>{t('qualityCycleOpenLine', { fills: c.openFills, savings: money(c.openSavingsCents) })}</div>}
                                        {c.otherSavingsCents !== 0 && <div data-quality-other>{t('qualityCycleOtherLine', { savings: money(c.otherSavingsCents) })}</div>}
                                    </td>
                                </tr>,
                                ...lines.map((l) => l.fill ? (
                                    <tr key={`f-${l.fill.id}`} className="border-t border-line" data-quality-fill={l.fill.id} id={`fill-${l.fill.id}`}>
                                        <td className="px-3.5 py-2"><Link prefetch={false} className="text-brand-ink hover:underline"
                                            href={{ pathname: '/ledger', query: { tab: 'records', account: l.fill.account, entry: l.fill.id }, hash: 'entry-' + l.fill.id }}>{l.fill.date}</Link></td>
                                        <td className="px-3.5 py-2 font-semibold">{l.fill.symbol}<span className="ms-1.5 text-[11px] font-normal text-faint">{view?.names?.[l.fill.account] ?? l.fill.account}</span></td>
                                        <td className="px-3.5 py-2 text-end">{l.fill.price.toFixed(2)}</td>
                                        <td className="px-3.5 py-2 text-end">{pct(l.fill.vsOpenPct)}</td>
                                        <td className="px-3.5 py-2 text-end">{pct(l.fill.vsTypicalPct)}</td>
                                        <td className="px-3.5 py-2 text-end">{pct(l.fill.vsIexPct)}</td>
                                        <td className="px-3.5 py-2 text-end">{dollars(l.fill.limit)}{l.fill.withinLimit !== null && <span className="ms-1 text-[11px] text-faint">{l.fill.withinLimit ? t('qualityWithin') : t('qualityAbove')}</span>}</td>
                                        <td className="px-3.5 py-2 text-end">
                                            {money(l.fill.savingsCents)}
                                            {l.fill.savingsCents === null && <span className="ms-1 text-[11px] text-faint" data-not-counted>{!l.fill.plan ? t('qualityOffPlan') : t('qualityNotCounted')}</span>}
                                        </td>
                                    </tr>
                                ) : (
                                    <tr key={`m-${l.missed!.date}`} className="border-t border-line" data-quality-missed={l.missed!.date} data-status={l.missed!.status}>
                                        <td className="px-3.5 py-2">{l.missed!.date}</td>
                                        <td className="px-3.5 py-2 font-semibold">{l.missed!.symbol}</td>
                                        <td className="px-3.5 py-2 text-end text-faint" colSpan={4}>
                                            {l.missed!.next ? t('qualityMissedNext', { date: l.missed!.next.date, price: l.missed!.next.price.toFixed(2), shares: l.missed!.plannedShares ?? '—' }) : t('qualityMissed')}
                                        </td>
                                        <td className="px-3.5 py-2 text-end">{dollars(l.missed!.limit)}
                                            {l.missed!.basis !== 'unknown' && <span className="ms-1 text-[11px] text-faint">{t(l.missed!.basis === 'saved' ? 'qualitySavedBasis' : 'qualityRecomputedBasis')}</span>}</td>
                                        <td className="px-3.5 py-2 text-end">{l.missed!.status === 'partial'
                                            ? t('qualityPartial', { settled: l.missed!.settledShares ?? 0, remaining: l.missed!.remainingShares ?? 0 })
                                            : l.missed!.costCents === null
                                            ? t(l.missed!.reason === 'unknown-amount' ? 'qualityUnknownAmount' : l.missed!.reason === 'unknown-limit' ? 'qualityUnknownLimit' : 'qualityPending')
                                            : !view.checked?.includes(l.missed!.date) ? t('qualityPending') : money(-l.missed!.costCents)}</td>
                                    </tr>
                                )),
                            ];
                        })}
                    </tbody>
                    <tfoot>
                        <tr className="border-t border-line font-semibold" data-quality-total>
                            <td className="px-3.5 py-2" colSpan={4}>{t('qualityTotal', { filled: total.planned - total.missed, planned: total.planned, fills: total.filled })}</td>
                            <td className="px-3.5 py-2 text-end font-normal" colSpan={3}>{t('qualityTotalLine', { savings: money(total.savingsCents), missed: money(unresolved ? null : total.missedCents), pending: view.missed.filter(m => m.status !== 'done' || !view.checked?.includes(m.date)).length })}</td>
                            <td className="px-3.5 py-2 text-end" data-quality-net>{money(unresolved || !total.counted ? null : total.netCents)}</td>
                        </tr>
                    </tfoot>
                </table>
            </div>
        </div>
    );
}

// The cycle key each line belongs to, as the store grouped them
function cycleOfRow(view: FillQualityView, date: string): string {
    return view.cycleOf[date] ?? '';
}
