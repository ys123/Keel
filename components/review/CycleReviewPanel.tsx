import { getTranslations } from 'next-intl/server';
import Panel from '@/components/Panel';
import { TipText } from '@/components/ui/info-tip';
import type { CycleReview, FillQualityView } from '@/lib/review/store';
import { cycleTableTotals } from '@/lib/review/overview';
import FillQualityTable from '@/components/review/FillQualityTable';
import type { CycleRow, IdleRow } from '@/lib/review/cycle';
import { MARKUP_WINDOW, MARKUP_WINDOW_BEFORE, MARKUP_WINDOW_SINCE } from '@/lib/order-calc';
import { fixedText } from '@/lib/ledger/money';

const usd = (x: number | null) => (x === null ? '—' : `${fixedText(Math.abs(x)) === '0.00' ? '' : x > 0 ? '+' : '−'}$${fixedText(Math.abs(x))}`);
const price = (x: number | null) => (x === null ? '—' : fixedText(x));
const cash = (cents: number | null) => (cents === null ? '—' : `$${fixedText(cents / 100)}`);
const days = (x: number | null) => (x === null ? '—' : fixedText(x, 1));

type Group = { key: string; account: CycleRow['account']; rows: CycleRow[]; idle: IdleRow | null };

/** One group per cycle and account: its buy rows and (R50) its idle cash, which is per account, not per symbol. */
function groupsOf(rows: readonly CycleRow[], idle: readonly IdleRow[]): Group[] {
    const map = new Map<string, Group>();
    const get = (key: string, account: CycleRow['account']) => {
        const id = `${key}:${account}`;
        let g = map.get(id);
        if (!g) map.set(id, (g = { key, account, rows: [], idle: null }));
        return g;
    };
    for (const r of rows) get(r.key, r.account).rows.push(r);
    for (const i of idle) get(i.key, i.account).idle = i;
    return [...map.values()].sort((a, b) => b.key.localeCompare(a.key) || a.account.localeCompare(b.account));
}

// /performance → "Each cycle" (R36): one row per cycle, account and symbol, newest first. Sums and means of the finished
// cycles sit under the header. Formulas: lib/review/cycle.ts (requirements §10). R50 adds idle cash per cycle and
// account (spanning that account's symbol rows), and cycles with cash but no buy.
export default async function CycleReviewPanel({ review, quality = null }: { review: CycleReview | null; quality?: FillQualityView | null }) {
    const t = await getTranslations('Performance');
    const rows = review?.rows ?? [];
    const totals = review?.totals;
    const groups = groupsOf(rows, review?.idle ?? []);
    // One scope for the totals row (B-15): fees/idle cover the finished cycle rows in the table only.
    const table = cycleTableTotals(rows, review?.idle ?? []);
    const idleTotals = table.idle;
    return (
        <Panel id="cycle-review-panel" title={t('cycleTitle')} info={<><TipText>{t('cycleSub')}</TipText><TipText>{t('cycleInfo')}</TipText><TipText>{t('cycleHow')}</TipText><TipText>{t('cycleIdleHow', { basket: review?.basket.length ? review.basket.join(' / ') : '—' })}</TipText></>} guide="cycle-review">
            {groups.length === 0 ? <p className="p-4 text-[13px] text-faint">{t('cycleNone')}</p> : (
                <div className="overflow-x-auto">
                    <table className="w-full min-w-[980px] text-[13px] tabular-nums [&_tr>th:first-child]:sticky [&_tr>th:first-child]:left-0 [&_tr>th:first-child]:bg-card [&_tr>td:first-child:not([colspan])]:sticky [&_tr>td:first-child:not([colspan])]:left-0 [&_tr>td:first-child:not([colspan])]:bg-card" data-cycle-review>
                        <thead className="whitespace-nowrap text-[12px] text-faint">
                            <tr>
                                <th className="px-3.5 py-2 text-start font-medium">{t('cycle')}</th>
                                <th className="px-3.5 py-2 text-start font-medium">{t('cycleSymbol')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('cycleBuys')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('cycleA')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('cycleB')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('cycleTiming')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('cycleSplit')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('cycleFees')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('cycleIdle')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('cycleWait')}</th>
                                <th className="px-3.5 py-2 text-end font-medium">{t('cycleOpportunity')}</th>
                            </tr>
                            {((totals && totals.cycles > 0) || idleTotals.cycles > 0) && (
                                <tr className="border-t border-line font-semibold" data-cycle-totals>
                                    <td className="px-3.5 py-2" colSpan={5}>{t('cycleTotals', { count: totals?.cycles ?? 0 })}</td>
                                    <td className="px-3.5 py-2 text-end">{usd(totals?.timingUsd ?? null)}<div className="text-[11.5px] font-normal text-faint">{t('cycleMean', { value: usd(totals?.meanTimingUsd ?? null) })}</div></td>
                                    <td className="px-3.5 py-2 text-end">{usd(totals?.splitVsLumpUsd ?? null)}<div className="text-[11.5px] font-normal text-faint">{t('cycleMean', { value: usd(totals?.meanSplitVsLumpUsd ?? null) })}</div></td>
                                    <td className="px-3.5 py-2 text-end">{cash(table.feesCents)}</td>
                                    <td className="px-3.5 py-2 text-end" data-idle-total>{cash(idleTotals.avgIdleCents)}</td>
                                    <td className="px-3.5 py-2 text-end">{days(idleTotals.waitDays)}</td>
                                    <td className="px-3.5 py-2 text-end">{idleTotals.cycles ? usd(idleTotals.opportunityUsd) : '—'}</td>
                                </tr>
                            )}
                        </thead>
                        <tbody>
                            {groups.map((g) => {
                                const span = Math.max(1, g.rows.length);
                                const idleCells = (
                                    <>
                                        <td rowSpan={span} className="px-3.5 py-2 text-end" data-idle>{g.idle ? cash(g.idle.avgIdleCents) : '—'}</td>
                                        <td rowSpan={span} className="px-3.5 py-2 text-end">{g.idle ? days(g.idle.waitDays) : '—'}</td>
                                        <td rowSpan={span} className="px-3.5 py-2 text-end">
                                            {g.idle ? usd(g.idle.opportunityUsd) : '—'}
                                            {g.idle?.status === 'running' && <div className="text-[11.5px] text-faint">{t('cycleRunning')}</div>}
                                        </td>
                                    </>
                                );
                                if (!g.rows.length) return (
                                    <tr key={`${g.key}-${g.account}`} className="border-t border-line align-top" data-cycle-row={g.key} data-status="no-buys">
                                        <td className="px-3.5 py-2">{g.key}{g.idle && <div className="text-[11.5px] text-faint">{g.idle.d1} – {g.idle.next}</div>}</td>
                                        <td className="px-3.5 py-2"><span className="text-[12px] text-faint">{review?.names?.[g.account] ?? g.account}</span></td>
                                        <td className="px-3.5 py-2 text-end text-faint" colSpan={6}>{t('cycleNoBuys')}</td>
                                        {idleCells}
                                    </tr>
                                );
                                return g.rows.map((r, i) => (
                                    <tr key={`${r.key}-${r.account}-${r.symbol}`} className="border-t border-line align-top" data-cycle-row={r.key} data-status={r.status}>
                                        <td className="px-3.5 py-2">{r.key}<div className="text-[11.5px] text-faint">{r.d1} – {r.next}</div></td>
                                        <td className="px-3.5 py-2"><b className="mono">{r.symbol}</b> <span className="text-[12px] text-faint">{review?.names?.[r.account] ?? r.account}</span></td>
                                        <td className="px-3.5 py-2 text-end">{r.buys}{r.offPlan > 0 && <div className="text-[11.5px] text-down">{t('cycleOffPlan', { count: r.offPlan })}</div>}</td>
                                        <td className="px-3.5 py-2 text-end">{price(r.avgA)}</td>
                                        {r.status === 'done' ? (
                                            <>
                                                <td className="px-3.5 py-2 text-end">{price(r.avgB)}</td>
                                                <td className="px-3.5 py-2 text-end">{usd(r.timingUsd)}</td>
                                                <td className="px-3.5 py-2 text-end">{usd(r.splitVsLumpUsd)}</td>
                                            </>
                                        ) : (
                                            <td className="px-3.5 py-2 text-end text-faint" colSpan={3}>{t(r.status === 'running' ? 'cycleRunning' : 'cycleIncomplete')}</td>
                                        )}
                                        <td className="px-3.5 py-2 text-end">{cash(r.feesCents)}</td>
                                        {i === 0 && idleCells}
                                    </tr>
                                ));
                            })}
                        </tbody>
                    </table>
                </div>
            )}
            {(review?.byWindow.length ?? 0) > 1 && (
                // R55: cycles before and after the limit window change are counted apart
                <ul className="px-3.5 pt-2 text-[12px]" data-cycle-by-window>
                    {review!.byWindow.map((g) => (
                        <li key={String(g.markupWindow)} data-markup-window={g.markupWindow ?? 'mixed'}>
                            {/* Test report BUG-09: each group names its window and dates, from the same constants as the
                                protocol line above, so "60" here and "60 → 500" there read as one story */}
                            {g.markupWindow === null
                                ? t('cycleWindowMixed', { since: MARKUP_WINDOW_SINCE, before: MARKUP_WINDOW_BEFORE, window: MARKUP_WINDOW, from: g.from, to: g.to })
                                : t('cycleWindow', { window: g.markupWindow, from: g.from, to: g.to })}
                            {' · '}{g.totals.cycles > 0
                                ? t('cycleWindowTotals', { count: g.totals.cycles, timing: usd(g.totals.timingUsd), split: usd(g.totals.splitVsLumpUsd) })
                                : t('cycleWindowNoneDone')}
                        </li>
                    ))}
                </ul>
            )}
            <FillQualityTable view={quality} />
            <p className="px-3.5 pb-3 pt-2 text-[12px] text-faint" data-below-note>
                {t('cycleBelowNote', { rate: Math.round((review?.touch21?.rate ?? 0.8) * 100), symbol: review?.touch21?.symbol ?? 'QQQ' })}
            </p>
        </Panel>
    );
}
