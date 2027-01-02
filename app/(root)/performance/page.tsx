import { ledgerFilters } from '@/lib/ledger/record-filters';
import Workspace, { FinanceLink, TabContent } from '@/components/finance/Workspace';
import CycleExplorer from '@/components/review/CycleExplorer';
import ReviewOverview, { Receipts } from '@/components/review/ReviewOverview';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { getPortfolios } from '@/lib/portfolio';
import { scopeCycles, scopeQuality } from '@/lib/review/overview';
import { getOrderGuide } from '@/lib/actions/order-settings.actions';
import Link from 'next/link';
import { getTimeZone, getTranslations } from 'next-intl/server';
import { displayDay } from '@/lib/display-time';
import Panel from '@/components/Panel';
import { TipText } from '@/components/ui/info-tip';
import { MIN_EDGE, MIN_WEEKS } from '@/lib/shadow/gates';
import { getShadowProgress } from '@/lib/shadow/store';
import { SHADOW_TESTS } from '@/lib/shadow/signals';
import { getBehaviorReview } from '@/lib/behavior-review';
import { getBoundaryReview } from '@/lib/boundary-review';
import { MIN_BOUNDARY_WEEKS } from '@/lib/ledger/boundary-audit';
import { getPolicyState } from '@/lib/actions/policy.actions';
import { getFundingChanges } from '@/lib/actions/funding.actions';
import { policyDiff, type PolicyChange, type PolicySettings } from '@/lib/policy';
import type { StockPlan } from '@/lib/stock-plan';
import { getStockHistory } from '@/lib/actions/stock-plan.actions';
import { getReturnReview, getCycleReview, getFillQuality } from '@/lib/review/store';
import AnnualReviewPanel from '@/components/review/AnnualReviewPanel';
import { getLedgers } from '@/lib/actions/ledger.actions';
import { getDailyBarsResult } from '@/lib/market/daily-bars';
import { failedValuationNotes, isShareAdjustmentEntry, valuationNotes, type ValuationNotes } from '@/lib/valuation-check';
import CycleReviewPanel from '@/components/review/CycleReviewPanel';
import ProtocolPanel from '@/components/review/ProtocolPanel';
import { getReviewProtocol } from '@/lib/review/protocol-store';
import { SESSION_MODES } from '@/lib/watch';

export async function generateMetadata() {
    const t = await getTranslations('Performance');
    return { title: `${t('title')} | Keel` };
}

const pct = (x: number | null, digits = 2) => (x === null ? '—' : `${x > 0 ? '+' : ''}${(x * 100).toFixed(digits)}%`);

// Review page. T9: shadow signals and their pre-registered gates. A signal's suggested price is not shown until it passes.
export default async function PerformancePage({ searchParams }: { searchParams: Promise<{ tab?: string; account?: string; ledger?: string }> }) {
    const f = await getTranslations('Finance');
    const [{ tab, account: requested, ledger: previous }, portfolios] = await Promise.all([searchParams, getPortfolios(await requireUserIdForRead())]);
    const account = portfolios.find(p => p.id === requested)?.id;
    const etf = portfolios.find(p => p.role === 'etf' && (!account || account === p.id));
    const plan = etf && { id: etf.id, source: etf.source };
    const back = typeof previous === 'string' && previous.length > 0 && previous.length < 1500 ? new URLSearchParams(previous) : null;
    const priorAccount = portfolios.find(p => p.id === back?.get('account'))?.id;
    const returnHref = back ? '/ledger?' + new URLSearchParams({ tab: 'records', ...ledgerFilters(back), ...(priorAccount && { account: priorAccount }) }) : null;
    const t = await getTranslations('Performance');
    const [rawCycles, returns, progress, behavior, policy, fundingChanges, boundary, stocks, rawQuality] = await Promise.all([getCycleReview().catch(() => null), getReturnReview(account).catch(() => null), getShadowProgress().catch(() => []), getBehaviorReview().catch(() => null), getPolicyState(), getFundingChanges(), getBoundaryReview().catch(() => null), getStockHistory(), getFillQuality().catch(() => null)]);
    const cycles = scopeCycles(rawCycles, account);
    const quality = scopeQuality(rawQuality, account);
    const annual = returns?.review ?? null;
    // G6 C-26 (presentation only): label stale/missing valuation prices and splits with no ledger
    // corporate-action entry, instead of letting the review conclude silently on them. Stored bars only.
    const valuation: ValuationNotes | null = await (async () => {
        if (!annual) return null;
        try {
            const ledgers = (await getLedgers()).filter((v) => !account || v.account === account);
            const held = [...new Set(ledgers.flatMap((v) => Object.entries(v.holdings.positions)
                .filter(([, qty]) => qty !== 0).map(([symbol]) => symbol.toUpperCase())))].sort();
            if (!held.length) return null;
            const entries = ledgers.flatMap((v) => v.entries);
            const firstFill = new Map<string, string>();
            for (const e of entries) {
                if (e.kind !== 'fill' || !e.symbol) continue;
                const s = e.symbol.toUpperCase();
                if (!firstFill.has(s) || e.effectiveDate < firstFill.get(s)!) firstFill.set(s, e.effectiveDate);
            }
            const corporateActions = entries.flatMap((e) => isShareAdjustmentEntry(e)
                ? [{ symbol: e.symbol!.toUpperCase(), date: e.effectiveDate }] : []);
            const perSymbol = await Promise.all(held.map(async (symbol) => {
                const daily = await getDailyBarsResult(symbol, firstFill.get(symbol), { storedOnly: true });
                const bars = (daily?.bars ?? []).filter((b) => b.date <= annual.valuationDate);
                const priceDate = bars.at(-1)?.date ?? null;
                return {
                    held: { symbol, priceDate },
                    splits: bars.filter((b) => b.splitFactor !== 1 && b.date >= (firstFill.get(symbol) ?? ''))
                        .map((b) => ({ symbol, date: b.date, factor: b.splitFactor })),
                };
            }));
            return valuationNotes({ valuationDate: annual.valuationDate, held: perSymbol.map((x) => x.held),
                splits: perSymbol.flatMap((x) => x.splits), corporateActions });
        } catch (error) {
            // L6-13: a failed integrity check is labelled on the page, never silently dropped.
            console.error('valuation integrity check failed', error);
            return failedValuationNotes(annual.valuationDate);
        }
    })();
    const guide = plan ? await getOrderGuide(policy.current?.settings.symbol ?? '') : null;
    const blocked = !!guide?.failed || !!returns?.incomplete;
    const protocol = await getReviewProtocol({ cycles: blocked || !quality ? null : cycles, annual: blocked ? null : annual,
        behavior, quality: blocked ? null : quality }).catch(() => null);
    const tp = await getTranslations('PolicyCard');
    const fieldValue = (field: Exclude<PolicyChange['field'], 'etfTargets' | 'stockPlans'>, value: string | number) =>
        field === 'orderType' ? tp(`orderTypes.${value as 'single' | 'ladder'}`)
            : field === 'shares' ? tp(`shareModes.${value as 'whole' | 'frac'}`)
                : field === 'singleStockLimit' ? `${+(Number(value) * 100).toFixed(2)}%`
                    : String(value);
    const planValue = (p: StockPlan | null) => p ? t('stockPlanValue', { budget: `$${(p.lossBudgetCents / 100).toFixed(2)}`, buys: p.totalBuys, start: p.startWeek }) : t('stockPlanNone');
    const change = (c: PolicyChange) => c.field === 'etfTargets'
        ? `${t('fields.etfTargets')}: ${c.changes.map((x) => `${x.symbol} ${+(x.from / 100).toFixed(2)}% → ${+(x.to / 100).toFixed(2)}%`).join(', ')}`
        : c.field === 'stockPlans'
            ? `${t('fields.stockPlans')}: ${c.changes.map((x) => t('stockPlanChange', { symbol: x.symbol, from: planValue(x.from), to: planValue(x.to) })).join('; ')}`
            : `${t(`fields.${c.field}`)}: ${fieldValue(c.field, c.from)} → ${fieldValue(c.field, c.to)}`;
    const settingsLine = (s: PolicySettings) => `${tp('summary', { symbol: s.symbol, orderType: tp(`orderTypes.${s.orderType}`), shares: tp(`shareModes.${s.shares}`), days: s.coolingDays })} · ${tp('summaryMore', {
        limit: +(s.singleStockLimit * 100).toFixed(2),
        targets: s.etfTargets.map((x) => `${x.symbol} ${+(x.weight / 100).toFixed(2)}%`).join(' / '),
    })}`;
    const timeZone = await getTimeZone();
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const num = (x: number | null, d = 1) => (x === null ? '—' : x.toFixed(d));
    return (
        <Workspace page="performance" initial={tab} accounts={portfolios.map(({ id, name }) => ({ id, name }))} account={account}>
            {returnHref && <div className="finance-inline"><FinanceLink href={returnHref}>{f('backFiltered')}</FinanceLink></div>}
            <TabContent name="summary">
                <div id="review" className="finance-stack">
                    <ReviewOverview key={account ?? 'all'} periods={returns?.periods ?? null} account={account} plan={plan}
                        quality={quality} cycles={cycles} blocked={blocked} reviewDate={protocol?.reviewDate} valuation={valuation} />
                </div>
            </TabContent>
            <TabContent name="cycles">
                <Receipts plan={plan} quality={quality} />
                <CycleExplorer key={account ?? 'all'} review={cycles} quality={quality} />
                <CycleReviewPanel review={cycles} quality={quality} />
            </TabContent>
            <TabContent name="annual">
                {blocked && <p className="finance-notice">{f('verifyHelp')}</p>}
                <AnnualReviewPanel review={annual} valuation={valuation} />
            </TabContent>
            <TabContent name="rules">
                {blocked && <p className="finance-notice">{f('verifyHelp')}</p>}
                {account && <p className="finance-note">{f('globalRule')}</p>}
                <ProtocolPanel view={protocol} quality={quality} />
            </TabContent>
            <TabContent name="history">
                {account && <p className="finance-note">{f('global')}</p>}
                <h2 className="section-title mt-2 px-1" id="behavior">{t('groups.behavior')}</h2>
                <Panel title={t('boundaryTitle')} info={<><TipText>{t('boundarySub')}</TipText><TipText>{t('boundaryInfo')}</TipText></>} guide="boundary-week">
                    {!boundary || boundary.weeks.length === 0 ? <p className="p-4 text-[13px] text-faint">{t('boundaryNone')}</p> : (
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[560px] text-[13px] tabular-nums">
                                <thead className="text-[12px] text-faint">
                                    <tr>
                                        <th className="px-3.5 py-2 text-start font-medium">{t('boundaryWeek')}</th>
                                        <th className="px-3.5 py-2 text-start font-medium">{t('boundaryChoice')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('boundaryMerged')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('boundarySplit')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {[...boundary.weeks].reverse().map((w) => (
                                        <tr key={w.last} className="border-t border-line">
                                            <td className="px-3.5 py-2">{w.last} / {w.d1} <span className="mono text-faint">{w.symbol}</span></td>
                                            <td className="px-3.5 py-2">{t(`boundaryChoices.${w.choice}`)}</td>
                                            <td className="px-3.5 py-2 text-end">{w.merged ? `${pct(w.merged[5])} · ${pct(w.merged[21])}` : t('boundaryPending')}</td>
                                            <td className="px-3.5 py-2 text-end">{w.split ? `${pct(w.split[5])} · ${pct(w.split[21])}` : t('boundaryPending')}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    <p className="px-3.5 pb-3 text-[12px] text-faint">
                        {boundary && boundary.diff21
                            ? t('boundaryMean', { n: boundary.n, diff: pct(boundary.diff21.mean), t: boundary.diff21.t === null ? '—' : boundary.diff21.t.toFixed(2) })
                            : t('boundaryFew', { n: boundary?.n ?? 0, min: MIN_BOUNDARY_WEEKS })}
                    </p>
                </Panel>
                <Panel title={t('behaviorTitle')} info={<><TipText>{t('behaviorSub')}</TipText><TipText>{t('behaviorNote')}</TipText></>} guide="focus-trial">
                    {!behavior || behavior.blocks.length === 0 ? <p className="p-4 text-[13px] text-faint">{t('behaviorNone')}</p> : (
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[560px] text-[13px] tabular-nums">
                                <thead className="text-[12px] text-faint">
                                    <tr>
                                        <th className="px-3.5 py-2 text-start font-medium">{t('block')}</th>
                                        <th className="px-3.5 py-2 text-start font-medium">{t('focus')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('pageViews')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('offPlan')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('regret')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(['on', 'off'] as const).map((state) => {
                                        const s = behavior.summary[state];
                                        return (
                                            <tr key={state} className="border-t border-line font-semibold">
                                                <td className="px-3.5 py-2">{t('average', { count: s.blocks })}</td>
                                                <td className="px-3.5 py-2">{t(`focusStates.${state}`)}</td>
                                                <td className="px-3.5 py-2 text-end">{num(s.pageViews)}</td>
                                                <td className="px-3.5 py-2 text-end">{num(s.offPlanFills)}{s.unknownFills > 0 && <span className="text-[12px] text-faint"> +{s.unknownFills}?</span>}</td>
                                                <td className="px-3.5 py-2 text-end">{num(s.regretMean, 2)}</td>
                                            </tr>
                                        );
                                    })}
                                    {[...behavior.blocks].reverse().map((b) => (
                                        <tr key={b.start} className="border-t border-line text-faint">
                                            <td className="px-3.5 py-2">{day(b.start)} – {day(b.end - 1)}{b.partial ? ` ${t('running')}` : ''}</td>
                                            <td className="px-3.5 py-2">{t(`focusStates.${b.state}`)} · {Math.round(b.focusShare * 100)}%</td>
                                            <td className="px-3.5 py-2 text-end">{b.pageViews}</td>
                                            <td className="px-3.5 py-2 text-end">{b.offPlanFills}{b.unknownFills > 0 && <span className="text-[12px]"> +{b.unknownFills}?</span>}</td>
                                            <td className="px-3.5 py-2 text-end">{num(b.regretMean, 2)}{b.regretCount > 0 && <span className="text-[12px]"> ({b.regretCount})</span>}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </Panel>
                <Panel title={t('watchTitle')} info={<><TipText>{t('watchSub')}</TipText><TipText>{t('watchInfo')}</TipText></>}>
                    {!behavior || behavior.watch.every((w) => w.sessions === 0) ? <p className="p-4 text-[13px] text-faint">{t('watchNone')}</p> : (
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[640px] text-[13px] tabular-nums" data-watch-weeks>
                                <thead className="text-[12px] text-faint">
                                    <tr>
                                        <th className="px-3.5 py-2 text-start font-medium">{t('week')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('watchSessions')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('watchMinutes')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('watchByMode')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('offPlan')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('policyChanges')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {behavior.watch.map((w) => (
                                        <tr key={w.start} className="border-t border-line">
                                            <td className="px-3.5 py-2">{w.start}</td>
                                            <td className="px-3.5 py-2 text-end">{w.sessions}</td>
                                            <td className="px-3.5 py-2 text-end">{w.minutes}</td>
                                            <td className="px-3.5 py-2 text-end text-[12px] text-faint" data-by-mode>{SESSION_MODES.filter(m => m !== 'overview').map((m) => `${t(`watchModes.${m}`)} ${w.byMode[m]}`).join(' · ')}
                                                <div data-overview-minutes>{t('watchModes.overview')} {w.byMode.overview}</div></td>
                                            <td className="px-3.5 py-2 text-end">{w.offPlanFills}</td>
                                            <td className="px-3.5 py-2 text-end">{w.policyChanges}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    <div className="border-t border-line p-3.5" data-watch-notes>
                        <h3 className="mb-1.5 text-[12.5px] font-semibold">{t('watchNotes')}</h3>
                        {!behavior?.notes.length ? <p className="text-[12.5px] text-faint">{t('watchNotesNone')}</p> : (
                            <ul className="flex flex-col gap-1 text-[13px]">
                                {behavior.notes.map((n) => (
                                    <li key={n.id} className="flex flex-wrap items-baseline gap-x-2" data-watch-note={n.id}>
                                        <Link href={`/stocks/${encodeURIComponent(n.symbol)}?view=watch`} className="mono font-semibold hover:underline">{n.symbol}</Link>
                                        <span className="num text-[12px] text-faint">{n.time}</span>
                                        <span dir="auto">{n.text}</span>
                                        {n.view && <Link href={n.view} className="text-[12px] text-brand-ink hover:underline" data-note-view>{t('watchNoteView')}</Link>}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                </Panel>
                <Panel id="stocks" title={t('stockTitle')} info={t('stockSub')}>
                    {stocks.length === 0 ? <p className="p-4 text-[13px] text-faint">{t('stockNone')}</p> : (
                        <div className="flex flex-col divide-y divide-border text-[13px]">
                            {stocks.map((s) => (
                                <div key={s.symbol} className="flex flex-col gap-2 p-3.5" data-stock={s.symbol}>
                                    <h3 className="mono font-bold">{s.symbol}</h3>
                                    {[...s.reasons].reverse().map((r) => (
                                        <div key={r.version} className="flex flex-col gap-1" data-reason-version={r.version}>
                                            <p className="num text-faint">{t('stockReasonVersion', { version: r.version, date: displayDay(r.createdAt, timeZone) })}</p>
                                            <p dir="auto">{r.why}</p>
                                            <ul className="list-disc pl-5 text-faint">{r.invalidators.map((x, i) => <li key={i} dir="auto">{x}</li>)}</ul>
                                        </div>
                                    ))}
                                    {s.reviews.length > 0 && (
                                        <div className="flex flex-col gap-1">
                                            <p className="font-semibold">{t('stockReviews')}</p>
                                            <ul className="num text-faint">
                                                {s.reviews.map((r) => (
                                                    <li key={r.at} data-review={r.verdict}>{t('stockReviewRow', {
                                                        date: displayDay(r.at, timeZone),
                                                        pct: r.drawdown === null ? '—' : (Math.abs(r.drawdown) * 100).toFixed(1),
                                                        verdict: r.verdict === 'holds' || r.verdict === 'broken' ? t(`stockVerdict.${r.verdict}`) : '—',
                                                        version: r.decisionVersion === null ? '' : t('stockReviewVersion', { version: r.decisionVersion }),
                                                    })}</li>
                                                ))}
                                            </ul>
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </Panel>
                {/* ③ rule changes */}
                <h2 className="section-title mt-2 px-1" id="rules">{t('groups.rules')}</h2>
                <Panel title={t('policyTitle')} info={t('policySub')}>
                    {policy.versions.length === 0 ? <p className="p-4 text-[13px] text-faint">{t('policyNone')}</p> : (
                        <ul className="row-list text-[13px]">
                            {[...policy.versions].reverse().map((v) => {
                                const prev = policy.versions.find((x) => x.version === v.version - 1);
                                const changes = prev ? policyDiff(prev.settings, v.settings) : null;
                                return (
                                <li key={v.version} className="flex flex-col gap-0.5 px-3.5 py-2.5">
                                    <span className="flex flex-wrap items-baseline justify-between gap-2">
                                        <b>v{v.version}{policy.current?.version === v.version ? ` · ${t('inForce')}` : policy.pending.some((p) => p.version === v.version) ? ` · ${t('coolingOff')}` : ''}</b>
                                        <span className="num text-[12px] text-faint">{t('versionDates', { created: displayDay(v.createdAt, timeZone), effective: displayDay(v.effectiveAt, timeZone) })}</span>
                                    </span>
                                    {changes ? (
                                        <ul className="text-faint">{changes.map((c) => <li key={c.field}>{change(c)}</li>)}</ul>
                                    ) : (
                                        <span className="text-faint">{t('firstVersion', { summary: settingsLine(v.settings) })}</span>
                                    )}
                                    <span dir="auto">{v.reason}</span>
                                </li>
                                );
                            })}
                        </ul>
                    )}
                </Panel>
                {fundingChanges.length > 0 && (
                    <Panel title={t('fundingTitle')} info={t('fundingSub')}>
                        <ul className="row-list text-[13px]">
                            {fundingChanges.map((c) => (
                                <li key={c.at} className="flex flex-wrap items-baseline justify-between gap-2 px-3.5 py-2.5">
                                    <span>{t('fundingChange', { old: c.old, value: c.value, from: c.from })}</span>
                                    <span className="num text-[12px] text-faint">{day(Date.parse(c.at))}</span>
                                </li>
                            ))}
                        </ul>
                    </Panel>
                )}
                {/* ④ shadow signals (recorded, never traded) */}
                <h2 className="section-title mt-2 px-1" id="shadow">{t('groups.shadow')}</h2>
                <Panel title={t('shadowTitle')} info={<><TipText>{t('shadowSub')}</TipText><TipText>{t('shadowInfo', { weeks: MIN_WEEKS, edge: (MIN_EDGE * 100).toFixed(1), tests: SHADOW_TESTS })}</TipText><TipText>{t('shadowNote')}</TipText></>} guide="shadow">
                    {progress.length === 0 ? <p className="p-4 text-[13px] text-faint">{t('shadowNone')}</p> : (
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[560px] text-[13px] tabular-nums">
                                <thead className="text-[12px] text-faint">
                                    <tr>
                                        <th className="px-3.5 py-2 text-start font-medium">{t('signal')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('weeks')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('meanEdge')}</th>
                                        <th className="px-3.5 py-2 text-end font-medium">{t('tValue')}</th>
                                        <th className="px-3.5 py-2 text-start font-medium">{t('status')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {progress.map((p) => (
                                        <tr key={`${p.signal}-${p.symbol}`} className="border-t border-line align-top">
                                            <td className="px-3.5 py-2.5">
                                                <b>{t(`signals.${p.signal}`)}</b> <span className="mono text-faint">{p.symbol}</span>
                                                <div className="text-[12px] text-faint">{t(`signalHelp.${p.signal}`)}</div>
                                            </td>
                                            <td className="px-3.5 py-2.5 text-end">{p.weeks} / {MIN_WEEKS}{p.pending > 0 && <div className="text-[12px] text-faint">{t('pending', { count: p.pending })}</div>}{p.executableExcludedWeeks > 0 && <div className="text-[12px] text-faint">{t('shadowExcluded', { count: p.executableExcludedWeeks })}</div>}</td>
                                            <td className="px-3.5 py-2.5 text-end">{pct(p.meanEdge, 3)}<div className="text-[12px] text-faint">{t('shadowBasis', { ideal: pct(p.idealMeanEdge, 3), same: p.noDifferenceWeeks })}</div></td>
                                            <td className="px-3.5 py-2.5 text-end">{p.t === null ? '—' : p.t.toFixed(2)}<div className="text-[12px] text-faint">{t('tNeeded', { t: p.tNeeded.toFixed(2) })}</div></td>
                                            <td className="px-3.5 py-2.5">
                                                <span className={p.status === 'passed' ? 'text-up' : p.status === 'failing' ? 'text-down' : 'text-faint'}>{t(`statuses.${p.status}`)}</span>
                                                {p.suggestion && (
                                                    <div className="text-[12px]">
                                                        {t('suggestion', { date: p.suggestion.buyDate, limits: p.suggestion.ladder.map((l) => `$${(l.limitCents / 100).toFixed(2)} × ${Math.round(l.weight * 100)}%`).join(' · ') })}
                                                    </div>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </Panel>
            </TabContent>
        </Workspace>
    );
}
