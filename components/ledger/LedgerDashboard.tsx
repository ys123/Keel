import { FinanceLink, TabContent, TabLink } from '@/components/finance/Workspace';
import { getLocale, getTranslations } from 'next-intl/server';
import Panel from '@/components/Panel';
import { TipText } from '@/components/ui/info-tip';
import { formatCents } from '@/lib/ledger/money';
import { formatDividendDate } from '@/lib/dividends';
import { colorsOf, type CheckState, type DashboardView, type DataCame } from '@/lib/ledger/dashboard-model';
import { ColumnBars, CostValueBar, Donut, MonthCells, ReturnBar, Ring, Sparkline, UpDownBars } from '@/components/ledger/charts';
import ValueVsInvested from '@/components/ledger/ValueVsInvested';

const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${formatCents(Math.abs(n))}`;
const pct = (n: number | null, d = 2) => (n === null ? '' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(d)}%`);
const tone = (n: number | null) => (!n ? '' : n > 0 ? 'text-up' : 'text-down');
const whole = (cents: number) => `$${Math.round(cents / 100).toLocaleString('en-US')}`;

type T = Awaited<ReturnType<typeof getTranslations<'LedgerPage'>>>;

/** "pulled today 09:00 · reconciled": one line per Portfolio, used on its card and in the data status row. */
export function cameText(t: T, came: DataCame, when: (iso: string) => string): string {
    switch (came.kind) {
        case 'pulled': return t(came.ok ? 'dataStatus.pulled' : 'dataStatus.pullFailed', { time: when(came.at) });
        case 'neverPulled': return t('dataStatus.neverPulled');
        case 'notConnected': return t('dataStatus.notConnected');
        case 'imported': return t('dataStatus.imported', { time: when(came.at) });
        case 'neverImported': return t('dataStatus.neverImported');
        case 'manual': return t('dataStatus.manual');
    }
}
export const cameBad = (came: DataCame) => (came.kind === 'pulled' && !came.ok) || came.kind === 'notConnected' || came.kind === 'neverPulled' || came.kind === 'neverImported';
export const statusOk = (came: DataCame, check: CheckState) => !cameBad(came) && check === 'reconciled';

export default async function LedgerDashboard({ view, profileHref, receivable = 0, reserved = 0, plan = false }: {
    view: DashboardView; profileHref: string; receivable?: number; reserved?: number | null; plan?: boolean;
}) {
    const f = await getTranslations('Finance');
    const t = await getTranslations('LedgerPage');
    const locale = await getLocale();
    const v = view;
    const maxBar = Math.max(1, ...v.holdings.map((h) => Math.max(h.costCents, h.valueCents ?? 0)));
    const month = (m: string) => t('dash.month', { m: Number(m.slice(5, 7)) });
    const cellLabels = { ok: t('dash.cellOk'), bad: t('dash.cellBad'), none: t('dash.cellNone') };
    const recentText = (r: DashboardView['recent'][number]) => {
        const qty = r.qty !== null ? Math.abs(r.qty).toLocaleString('en-US', { maximumFractionDigits: 4 }) : '';
        switch (r.kind) {
            case 'reinvestment': return t('dash.recentReinvestment', { symbol: r.symbol ?? '', qty });
            case 'buy': return t('dash.recentBuy', { symbol: r.symbol ?? '', qty });
            case 'sell': return t('dash.recentSell', { symbol: r.symbol ?? '', qty });
            case 'deposit': return t('dash.recentDeposit');
            case 'withdrawal': return t('dash.recentWithdrawal');
            case 'distribution': return t('dash.recentDistribution', { symbol: r.symbol ?? '' });
            default: return r.action;
        }
    };
    const q = v.quality;

    // G6 C-16: book cash already excludes unsettled proceeds (lib/ledger/value.ts routes them to the
    // receivable), so usable settled cash is the book cash itself; subtracting the receivable again showed
    // 70 + 40 pending as 30. The receivable and any ticket reserve are listed separately, not deducted twice.
    const cash = <section className="finance-card finance-cash">
        <dl className="finance-kpis">
            <div><dt>{f('cashBook')}</dt><dd>{formatCents(v.cashCents)}</dd></div>
            <div><dt>{f('cashPending')}</dt><dd>{formatCents(receivable)}</dd></div>
            {plan && <div><dt>{f('ticketReserve')}</dt><dd>{reserved === null ? f('unknown') : formatCents(reserved)}</dd></div>}
            <div><dt>{f('cashUsable')}</dt><dd>{formatCents(v.cashCents)}</dd></div>
        </dl>
        <div className="finance-line mt-3">
            <span className="finance-note">{f(plan ? 'cashNote' : 'cashInfo')}</span>
            <div className="finance-inline"><TabLink name="records">{f('checkLedger')}</TabLink>
                {plan && <FinanceLink href="/plan">{f('seePlan')}</FinanceLink>}</div>
        </div>
    </section>;
    return (
        <div className="@container flex flex-col gap-3" data-dashboard={v.key ?? 'all'}>
            <TabContent name="assets">
                <div className="grid items-stretch gap-3 @min-[900px]:grid-cols-2">
                    <Panel title={t('dash.totalsTitle')} info={<><TipText>{t('dash.totalsInfo')}</TipText><TipText>{t('value.closeNote')}</TipText></>} guide="ledger" bodyClassName="h-full">
                        <div className="@container flex flex-col gap-5 p-4" data-totals><div className="flex flex-col gap-5 @min-[600px]:flex-row @min-[600px]:items-center">
                            <div className="min-w-0 flex-1">
                                <p className="text-[12px] text-faint">{v.asOf ? t('dash.assetsAsOf', { date: v.asOf }) : t('dash.assets')}</p>
                                <p className="num finance-figure font-bold leading-tight tracking-tight" data-total-value>{v.valueCents === null ? '—' : formatCents(v.valueCents)}</p>
                                {/* G6 D1: two cutoffs, always separate — records can be newer than the last
                                    complete valuation, and known trades/cash stay visible while a price is missing */}
                                <div className="mt-1 flex flex-col gap-0.5 text-[12px] text-faint" data-cutoffs>
                                    {v.recordsThrough && <p>{t('dash.recordsThrough', { date: v.recordsThrough })} · {t('dash.knownCash', { amount: formatCents(v.cashCents) })}
                                        {v.holdings.filter((h) => h.valueCents === null).map((h) => ` · ${t('dash.missingHolding', { symbol: h.symbol, qty: h.qty })}`).join('')}</p>}
                                    {v.asOf && <p>{v.missingSymbols.length
                                        ? t('dash.valuationIncomplete', { date: v.asOf, symbols: v.missingSymbols.join(', ') })
                                        : t('dash.valuationThrough', { date: v.asOf })}</p>}
                                </div>
                                <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-[12px]">
                                    <div><dt className="text-faint">{t('dash.invested')}</dt><dd className="num text-[16px] font-semibold text-foreground">{formatCents(v.investedCents)}</dd></div>
                                    <div><dt className="text-faint">{t('dash.totalReturn')}</dt><dd className={`num text-[16px] font-semibold ${tone(v.totalReturnCents)}`}>{v.totalReturnCents === null ? '—' : `${signed(v.totalReturnCents)} · ${pct(v.totalReturnPct)}`}</dd><p className="text-xs text-faint">{t('dash.returnBasis', { bought: formatCents(v.boughtCents) })}</p></div>
                                    <div><dt className="text-faint">{t('dash.thisMonth')}</dt><dd className={`num text-[16px] font-semibold ${tone(v.monthCents)}`}>{v.monthCents === null ? '—' : signed(v.monthCents)}</dd></div>
                                    <div><dt className="text-faint">{t('dash.dividends')}</dt><dd className="num text-[16px] font-semibold text-foreground">{formatCents(v.dividendsNetCents)}</dd></div>
                                </dl>
                            </div>
                            <div className="flex items-center gap-4">
                                {/* G6 D1: with a missing price the share is unreliable — draw no segments and
                                    no percentages rather than ETF 0% / cash 100% */}
                                <Donut segments={v.missingSymbols.length ? [] : v.composition.map((c) => ({ key: `${c.label}-${c.kind}`, cents: c.cents ?? 0, color: c.color }))} center={v.investedSharePct === null ? '—' : `${Math.round(v.investedSharePct)}%`} caption={t('dash.investing')} />
                                <ul className="flex flex-col gap-1.5 text-[12px]" data-legend>
                                    {v.composition.map((c) => {
                                        const total = v.composition.reduce((s, x) => s + (x.cents ?? 0), 0);
                                        return (
                                            <li key={`${c.label}-${c.kind}`} className="grid grid-cols-[10px_auto_auto_auto] items-center gap-x-2">
                                                <i className="size-2.5 rounded-[2px]" style={{ background: c.color }} />
                                                <span>{c.kind === 'cash' ? t('dash.legendCash', { name: c.label }) : t(`dash.legendHoldings.${c.role === 'stock' ? 'stock' : c.role === 'etf' ? 'etf' : 'other'}`, { name: c.label })}</span>
                                                <b className="num text-end font-semibold" data-composition={c.kind}>{c.cents === null ? '—' : c.kind === 'cash' ? formatCents(c.cents) : whole(c.cents)}</b>
                                                <span className="num text-end text-faint">{!v.missingSymbols.length && c.cents !== null && total > 0 ? `${Math.round((c.cents / total) * 100)}%` : '—'}</span>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        </div></div>
                    </Panel>
                    <Panel title={t('dash.historyTitle')} sub={t('dash.historySub')} info={t('dash.historyInfo')} guide="ledger">
                        <div className="p-3"><ValueVsInvested points={v.history} /></div>
                    </Panel>
                </div>
                {cash}
                <div className="finance-line px-1">
                    <TabLink name="positions">{f('positions')}</TabLink>
                    <TabLink name="flow">{f('flow')}</TabLink>
                </div>
            </TabContent>
            <TabContent name="positions">
                <Panel title={t('holdingsTitle')} sub={v.key === null ? t('dash.holdingsSubAll') : t('dash.holdingsSub')} info={<><TipText>{t('holdingsSub')}</TipText><TipText>{t('value.totalReturnNote')}</TipText></>} guide="ledger">
                    {v.holdings.length === 0 ? <p className="p-4 text-[13px] text-faint">{t('dash.noHoldings')}</p> : (
                        <div className="px-4 pb-3" data-holdings>
                            {v.holdings.map((h) => {
                                const [c1] = colorsOf(h.index);
                                return (
                                    <div key={`${h.account}-${h.symbol}`} id={`holding-${v.key ?? 'all'}-${h.account}-${h.symbol}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b border-line py-3 last:border-0 @min-[700px]:grid-cols-[110px_minmax(0,1.6fr)_minmax(0,0.8fr)_120px_80px]" data-holding={h.symbol}>
                                        <div className="order-1">
                                            <a href={`/stocks/${encodeURIComponent(h.symbol)}`} className="font-semibold hover:underline">{h.symbol}</a>
                                            <FinanceLink className="ms-2 text-[12px]" href={`/ledger?tab=records&account=${encodeURIComponent(h.account)}&symbol=${encodeURIComponent(h.symbol)}&exact=1`}>{f('linked')}</FinanceLink>
                                            {v.key === null && <span className="ms-1.5 rounded bg-hover px-1 text-[10.5px] text-faint">{h.portfolio}</span>}
                                            <p className="num text-[12px] text-faint">{h.sharePct === null
                                                ? t('dash.missingHolding', { symbol: h.symbol, qty: h.qty.toLocaleString('en-US', { maximumFractionDigits: 4 }) })
                                                : t('dash.sharesShare', { qty: h.qty.toLocaleString('en-US', { maximumFractionDigits: 4 }), share: Math.round(h.sharePct) })}</p>
                                        </div>
                                        <div className="order-3 col-span-2 min-w-0 @min-[700px]:order-2 @min-[700px]:col-span-1">
                                            <p className="num mb-1 text-[12px] text-faint">{t('dash.costToValue', { cost: whole(h.costCents) })} <b className="text-foreground">{h.valueCents === null ? '—' : formatCents(h.valueCents)}</b></p>
                                            <CostValueBar costCents={h.costCents} valueCents={h.valueCents} max={maxBar} color={c1} />
                                        </div>
                                        <div className="order-4 min-w-0 @min-[700px]:order-3">
                                            <p className={`num mb-1 text-[12px] ${tone(h.returnCents)}`}>{h.returnCents === null ? '—' : `${signed(h.returnCents)} · ${pct(h.returnPct)}`}</p>
                                            <ReturnBar pct={h.returnPct} />
                                        </div>
                                        <div className="order-5 @min-[700px]:order-4">
                                            <p className="text-[11px] text-faint">{t('dash.last30')}</p>
                                            <Sparkline values={h.spark} color={c1} width={120} height={26} label={t('dash.last30Of', { symbol: h.symbol })} />
                                        </div>
                                        <div className="order-2 text-end @min-[700px]:order-5">
                                            <p className="text-[11px] text-faint">{t('dash.nextEx')}</p>
                                            <p className="num text-[13px] font-semibold">{h.nextEx ? `${formatDividendDate(h.nextEx.date, locale)}${h.nextEx.estimated ? ` ${t('dash.estimated')}` : ''}` : '—'}</p>
                                        </div>
                                    </div>
                                );
                            })}
                            <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-faint">
                                <span><i className="me-1 inline-block h-2 w-3 rounded-[2px] align-middle" style={{ background: 'var(--brand)' }} />{t('dash.keyValue')}</span>
                                <span><i className="me-1 inline-block h-2.5 w-0.5 bg-foreground align-middle" />{t('dash.keyCost')}</span>
                                <span><i className="me-1 inline-block h-2 w-3 rounded-[2px] align-middle" style={{ background: 'color-mix(in oklch, var(--down) 45%, transparent)' }} />{t('dash.keyUnder')}</span>
                                <span>{t('dash.keyReturn')}</span>
                            </p>
                        </div>
                    )}
                </Panel>
                <Panel title={t('dash.qualityTitle')} sub={t('dash.last6')} info={t('dash.qualityInfo')} guide="fill-quality">
                    <div className="flex flex-col items-center gap-3 p-4 text-[12px]" data-quality>
                        <div className="flex flex-wrap justify-center gap-6">
                            <figure className="flex flex-col items-center gap-1">
                                <Ring part={q.stock.within} whole={q.stock.counted} color="var(--brand)" label={t('dash.stockWithin')} />
                                <figcaption className="text-faint">{t('dash.stockWithin')}</figcaption>
                            </figure>
                            <figure className="flex flex-col items-center gap-1">
                                <Ring part={q.etf.within} whole={q.etf.counted} color="oklch(0.74 0.12 250)" label={t('dash.etfWithin')} />
                                <figcaption className="text-faint">{t('dash.etfWithin')}</figcaption>
                            </figure>
                        </div>
                        <dl className="grid grid-cols-2 gap-x-6 text-center">
                            <dt className="text-faint">{t('dash.vsOpen')}</dt><dt className="text-faint">{t('dash.saved')}</dt>
                            <dd className={`num text-[16px] font-semibold ${q.vsOpenPct === null ? '' : q.vsOpenPct <= 0 ? 'text-up' : 'text-down'}`}>{q.vsOpenPct === null ? '—' : pct(q.vsOpenPct, 2)}</dd>
                            <dd className="num text-[16px] font-semibold">{formatCents(q.savingsCents)}</dd>
                        </dl>
                    </div>
                </Panel>
            </TabContent>
            <TabContent name="flow">
                {cash}
                <div className="finance-duo">
                    <Panel title={t('dash.dividendsTitle')} sub={v.dividendSymbols.length ? t('dash.dividendsSub', { symbols: v.dividendSymbols.join(' · ') }) : undefined} info={t('dash.dividendsInfo')} guide="ledger">
                        <div className="p-4" data-dividends>
                            <ColumnBars color="oklch(0.74 0.12 250)" rows={v.dividends.map((d) => ({ label: month(d.month), value: Math.max(0, d.netCents), text: `$${(d.netCents / 100).toFixed(d.netCents >= 1000 ? 0 : 1)}` }))} />
                        </div>
                    </Panel>
                    <Panel title={t('dash.flowTitle')} sub={t('dash.flowSub')} info={t('dash.flowInfo')} action={<a href="#records" className="text-[12px] text-faint hover:underline">{t('dash.allRecords', { count: v.entriesCount })}</a>}>
                        <div className="@container p-4" data-flows><div className="grid gap-4 @min-[600px]:grid-cols-2 @min-[600px]:items-start"><div className="flex flex-col gap-3">
                            <p className="flex gap-4 text-[11.5px] text-faint">
                                <span><i className="me-1 inline-block size-2.5 rounded-[2px] align-middle" style={{ background: 'var(--up)' }} />{t('dash.flowIn')}</span>
                                <span><i className="me-1 inline-block size-2.5 rounded-[2px] align-middle" style={{ background: 'var(--brand)' }} />{t('dash.flowBuy')}</span>
                            </p>
                            <UpDownBars upColor="var(--up)" downColor="var(--brand)" rows={v.flows.map((f) => ({
                                label: month(f.month), up: f.depositCents, down: f.buyCents,
                                title: t('dash.flowTitleRow', { month: month(f.month), in: formatCents(f.depositCents), buy: formatCents(f.buyCents) }),
                            }))} />
                            </div><div className="flex flex-col gap-3">
                            {v.recent.length === 0 ? <p className="text-[13px] text-faint">{t('noEntries')}</p> : (
                                <ul className="text-[13px]" data-recent>
                                    {v.recent.map((r) => (
                                        <li key={r.id} className="flex items-baseline gap-3 border-b border-line py-1.5 last:border-0">
                                            <FinanceLink href={`/ledger?tab=records&entry=${encodeURIComponent(r.id)}${v.key ? '&account=' + encodeURIComponent(v.key) : ''}`}>{r.date.slice(5)}</FinanceLink>
                                            <span className="min-w-0 truncate">{recentText(r)}{v.key === null && <span className="ms-1.5 rounded bg-hover px-1 text-[10.5px] text-faint">{r.portfolio}</span>}</span>
                                            <span className={`num ms-auto ${r.amountCents > 0 ? 'text-up' : ''}`}>{signed(r.amountCents)}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                            <a href={profileHref} className="text-[12px] text-faint underline underline-offset-2">{t('dataStatus.goProfile')}</a>
                        </div></div></div>
                    </Panel>
                </div>
            </TabContent>
            <TabContent name="reconcile">
                <Panel title={t('dash.reconcileTitle')} sub={t('dash.reconcileSub')} info={t('dash.reconcileInfo')} guide="reconcile">
                    <div className="flex flex-col gap-3 p-4 text-[13px]" data-reconcile-cells>
                        {v.reconcile.map((r) => (
                            <a key={r.id} href={`#reconcile-${r.id}`} className="flex items-start gap-2.5 rounded hover:bg-hover">
                                <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-bold ${r.check === 'reconciled' ? 'bg-up-soft text-up' : 'bg-down-soft text-down'}`}>{r.check === 'reconciled' ? '✓' : '!'}</span>
                                <span className="flex min-w-0 flex-col gap-1">
                                    <span className="flex items-center gap-3"><b>{r.name}</b><MonthCells cells={r.cells} labels={cellLabels} /></span>
                                    <span className={`text-[12px] ${r.check === 'reconciled' ? 'text-faint' : 'text-down'}`}>{t(`dash.check.${r.check}`)}</span>
                                </span>
                            </a>
                        ))}
                        <p className="text-[11.5px] text-faint">{t('dash.cellsKey', { from: month(v.flows[0].month), to: month(v.flows.at(-1)!.month) })}</p>
                    </div>
                </Panel>
            </TabContent>
        </div>
    );
}
