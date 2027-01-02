import Link from "next/link";
import { getTranslations } from 'next-intl/server';
import Panel from '@/components/Panel';
import { TipText } from '@/components/ui/info-tip';
import { FOCUS_MIN_BLOCKS, IDLE_DAYS_LIMIT, MDE_FACTOR, MIN_N, PRECISION_PCT, REGRET_MAX, WITHHOLDING_GAP, type ProtocolQuestion } from '@/lib/review/protocol';
import type { ProtocolView } from '@/lib/review/protocol-store';
import { limitNetPendingReason } from '@/lib/review/overview';
import type { FillQualityView } from '@/lib/review/store';
import { fixedText } from '@/lib/ledger/money';

const signed = (x: number | null, d = 3) => (x === null ? '—' : `${fixedText(Math.abs(x), d) === (0).toFixed(d) ? '' : x > 0 ? '+' : '−'}${fixedText(Math.abs(x), d)}%`);
const rate = (x: number | null) => (x === null ? '—' : `${fixedText(x * 100, 1)}%`);
const money = (c: number | null) => (c === null ? '—' : `${c === 0 ? '' : c > 0 ? '+' : '−'}$${fixedText(Math.abs(c) / 100)}`);
const num = (x: number | null, d = 1) => (x === null ? '—' : fixedText(x, d));

// /performance → "Review protocol (2027-06-07)" (R49). Read only: the questions, criteria and constants live in
// lib/review/protocol.ts and nothing on any screen changes them.
export default async function ProtocolPanel({ view, quality = null }: { view: ProtocolView | null; quality?: FillQualityView | null }) {
    const t = await getTranslations('Performance');
    if (!view) return null;
    const statusClass = (s: ProtocolQuestion['status']) => (s === 'met' ? 'text-up' : s === 'insufficient' ? 'text-faint' : '');
    const params = { gap: +(WITHHOLDING_GAP * 100).toFixed(2), days: IDLE_DAYS_LIMIT, regret: REGRET_MAX, blocks: FOCUS_MIN_BLOCKS };
    return (
        <Panel title={t('protocolTitle', { date: view.reviewDate })} sub={t('protocolSub', { version: view.version })} info={<><TipText>{t('protocolInfo', { date: view.reviewDate })}</TipText><TipText>{t('protocolHow', { factor: MDE_FACTOR, min: MIN_N, precision: PRECISION_PCT })}</TipText></>} guide="review-protocol">
            <div className="space-y-3 p-3.5 text-sm">
                <div className="flex flex-wrap gap-2" data-protocol-summary>
                    {(['insufficient', 'running', 'met'] as const).map(status => <span key={status} className="pill">{t(`protocolStatus.${status}`)} · {view.questions.filter(q => q.status === status).length}</span>)}
                </div>
                {(view.cycleSamples.zeroBuyCycles > 0 || view.cycleSamples.incompleteKeys.length > 0 || view.cycleSamples.excludedCycles > 0) && (
                    <div className="text-[12px] text-faint" data-protocol-cycle-samples>
                        {t('protocolCycleSamples', { zero: view.cycleSamples.zeroBuyCycles, incomplete: view.cycleSamples.incompleteKeys.join(', ') || '—', excluded: view.cycleSamples.excludedCycles })}
                    </div>
                )}
                <nav className="flex flex-wrap gap-3 text-brand-ink">
                    <Link href="#cycle-review-panel">{t('cycleTitle')}</Link>
                    <Link href="#annual-review-panel">{t('yearTitle')}</Link>
                    <Link href="#behavior">{t('groups.behavior')}</Link>
                    <Link href="#rules">{t('groups.rules')}</Link>
                </nav>
            </div>
            <div className="overflow-x-auto">
                <table className="stack-sm w-full min-w-[760px] text-[13px] tabular-nums" data-protocol>
                    <thead className="whitespace-nowrap text-[12px] text-faint">
                        <tr>
                            <th className="px-3.5 py-2 text-start font-medium">{t('protocolQuestion')}</th>
                            <th className="px-3.5 py-2 text-end font-medium">n</th>
                            <th className="px-3.5 py-2 text-end font-medium">{t('protocolEstimate')}</th>
                            <th className="px-3.5 py-2 text-end font-medium">{t('protocolInterval')}</th>
                            <th className="px-3.5 py-2 text-end font-medium">MDE</th>
                            <th className="px-3.5 py-2 text-start font-medium">{t('status')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {view.questions.map((q, i) => (
                            <tr key={q.id} className="border-t border-line align-top" data-question={q.id} data-status={q.status}>
                                <td className="px-3.5 py-2.5">
                                    <b>{i + 1}. {t(`protocolQ.${q.id}`)}</b>
                                    <details className="mt-1 text-[12px] text-faint"><summary className="cursor-pointer">{t('criterionDetails')}</summary>{t(`protocolCriterion.${q.id}`, params)}</details>
                                    {(q.id === 'timing' || q.id === 'splitVsLump') && q.sample.sd !== null && q.projectedMde !== null && (
                                        <div className="text-[12px] text-faint">{t('protocolProjection', { date: view.reviewDate, n: q.projectedN, mde: fixedText(q.projectedMde) })}</div>
                                    )}
                                    {q.id === 'focus' && q.status === 'met' && (
                                        <div className="text-[12px] text-faint">{t('protocolFocusCompare', {
                                            onOff: num(q.on.offPlanFills), offOff: num(q.off.offPlanFills),
                                            onViews: num(q.on.pageViews), offViews: num(q.off.pageViews),
                                            onRegret: num(q.on.regretMean, 2), offRegret: num(q.off.regretMean, 2),
                                        })}</div>
                                    )}
                                </td>
                                {q.id === 'timing' || q.id === 'splitVsLump' ? (
                                    <>
                                        <td className="px-3.5 py-2.5 text-end" data-label="n">{q.sample.n}</td>
                                        <td className="px-3.5 py-2.5 text-end" data-label={t('protocolEstimate')}>{signed(q.sample.enough ? q.sample.mean : null)}</td>
                                        <td className="px-3.5 py-2.5 text-end" data-label={t('protocolInterval')}>{q.sample.enough ? `[${signed(q.sample.lo)}, ${signed(q.sample.hi)}]` : '—'}</td>
                                        <td className="px-3.5 py-2.5 text-end" data-label="MDE">{q.sample.mde === null ? '—' : `${fixedText(q.sample.mde, 3)}%`}</td>
                                    </>
                                ) : q.id === 'focus' ? (
                                    <>
                                        <td className="whitespace-nowrap px-3.5 py-2.5 text-end" data-label="n">{q.onBlocks} / {q.offBlocks}</td>
                                        <td className="px-3.5 py-2.5 text-end text-faint" colSpan={3} data-label={t('protocolEstimate')}>{t('protocolBlocks', { on: q.onBlocks, off: q.offBlocks, min: FOCUS_MIN_BLOCKS })}</td>
                                    </>
                                ) : q.id === 'withholding' ? (
                                    <>
                                        <td className="px-3.5 py-2.5 text-end" data-stack-hide>—</td>
                                        <td className="px-3.5 py-2.5 text-end" colSpan={3} data-label={t('protocolEstimate')}>{t('protocolWithholding', { actual: rate(q.actual), setting: rate(q.setting) })}</td>
                                    </>
                                ) : q.id === 'idle' ? (
                                    <>
                                        <td className="px-3.5 py-2.5 text-end" data-stack-hide>—</td>
                                        <td className="px-3.5 py-2.5 text-end" colSpan={3} data-label={t('protocolEstimate')}>{q.waitDays === null ? t('protocolIdlePending') : t('protocolIdle', { days: fixedText(q.waitDays, 1) })}</td>
                                    </>
                                ) : q.id === 'limitNet' ? (
                                    <>
                                        <td className="px-3.5 py-2.5 text-end" data-label="n">{q.cycles}</td>
                                        <td className="px-3.5 py-2.5 text-end" colSpan={3} data-label={t('protocolEstimate')}>{q.netCents !== null
                                            ? t('protocolLimitNet', { net: money(q.netCents), savings: money(q.savingsCents), missed: money(q.missedCents), pending: q.pending })
                                            : (() => { const r = limitNetPendingReason(quality);
                                                return r.kind === 'deferred'
                                                    ? t('protocolLimitNetDeferred', { counted: r.counted, pending: Math.max(r.pending, r.unchecked) })
                                                    : t('protocolLimitNetPending'); })()}</td>
                                    </>
                                ) : null}
                                <td className="px-3.5 py-2.5" data-label={t('status')}>
                                    <span className={statusClass(q.status)}>{t(`protocolStatus.${q.status}`)}</span>
                                    {q.status === 'insufficient' && (q.id === 'timing' || q.id === 'splitVsLump') && <div className="text-[12px] text-faint">{t('protocolNoChange')}</div>}
                                    {q.status === 'met' && <div className="text-[12px]">{t(`protocolThen.${q.id}`, params)}</div>}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <ul className="px-3.5 pb-3 text-[12px] text-faint" data-protocol-versions>
                {view.versions.map((v, i) => {
                    // R55: name the limit window change in words ("60 → 500 sessions, from …, reason: backtest")
                    const mw = (v.constants as { markupWindow?: { window: number; before: number; since: string } }).markupWindow;
                    const prev = i > 0 ? (view.versions[i - 1].constants as { markupWindow?: { window: number } }).markupWindow?.window ?? mw?.before : mw?.before;
                    return (
                        <li key={v.version} data-protocol-version={v.version}>
                            {t('protocolVersion', { version: v.version, date: v.at.slice(0, 10) })}
                            {mw && prev !== undefined && mw.window !== prev && <span data-protocol-markup-window> · {t('protocolMarkupWindow', { before: prev, window: mw.window, since: mw.since })}</span>}
                            {v.changed.length > 0 && ` · ${t('protocolChanged', { keys: v.changed.join(', ') })}`}
                        </li>
                    );
                })}
            </ul>
        </Panel>
    );
}
