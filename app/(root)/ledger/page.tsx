import { getOrderGuide } from '@/lib/actions/order-settings.actions';
import Workspace, { TabContent } from '@/components/finance/Workspace';
import LedgerRecords from '@/components/ledger/LedgerRecords';
import ReconcileSummary from '@/components/ledger/ReconcileSummary';
import { brokerImportHref, entryHref } from '@/lib/profile-tabs';
import { getLocale, getTimeZone, getTranslations } from 'next-intl/server';
import ImportReview from '@/components/ledger/ImportReview';
import Panel from '@/components/Panel';
import { TipText } from '@/components/ui/info-tip';
import EntryList, { type FillMark } from '@/components/ledger/EntryList';
import { getFillQuality } from '@/lib/review/store';
import ValueTable from '@/components/ledger/ValueTable';
import EntryAuditCard from '@/components/ledger/EntryAuditCard';
import PendingEventsCard from '@/components/ledger/PendingEventsCard';
import { getPendingEvents } from '@/lib/actions/events.actions';
import { getEntryAudit } from '@/lib/market/entry-audit';
import { getStockSymbols } from '@/lib/actions/stock-plan.actions';
import { getLedgers, type LedgerView } from '@/lib/actions/ledger.actions';
import { LedgerActions, PortfolioBar, AccountCard, AccountSection, AccountSwitchProvider, AccountView } from '@/components/ledger/AccountSwitch';
import LedgerDashboard, { cameBad, cameText, statusOk } from '@/components/ledger/LedgerDashboard';
import { Sparkline } from '@/components/ledger/charts';
import { buildView, colorsOf, type CheckState, type DataCame, type PortfolioInput } from '@/lib/ledger/dashboard-model';
import { tradingDates, valueHistory, type Close } from '@/lib/ledger/dashboard';
import { getDailyBarsResult } from '@/lib/market/daily-bars';
import { nowInNewYork } from '@/lib/nyse-calendar';
import { getIbkrStatus } from '@/lib/actions/ibkr.actions';
import { formatCents } from '@/lib/ledger/money';
import { reconciliationCheck } from '@/lib/ledger/reconcile-history';
import { getLedgerPrices } from '@/lib/ledger/prices';
import { valueLedger } from '@/lib/ledger/value';
import { getDividendSnapshots } from '@/lib/actions/dividends.actions';
import { displayDay, whenFormat } from '@/lib/display-time';

export async function generateMetadata() {
    const t = await getTranslations('LedgerPage');
    return { title: `${t('metaTitle')} | Keel` };
}

type Translate = Awaited<ReturnType<typeof getTranslations<'LedgerPage'>>>;

function ReconcileTable({ view, t, auto }: { view: LedgerView; t: Translate; auto: boolean }) {
    const broker = view.portfolio.name;
    const r = view.reconcile;
    return (
        <>
            {!view.reconciledThisMonth && <p className="px-4 pt-3 text-[13px] font-medium text-warn" data-not-reconciled>{t('notReconciledThisMonth')}</p>}
            {!r ? <p className="p-4 text-[13px] text-faint">{auto ? t('reconcileHelpIbkr') : t('reconcileHelp')} <a className="text-brand-ink underline" href={auto ? "/profile?tab=broker#ibkr" : entryHref(view.account, true)}>{t('dataStatus.goProfile')}</a></p> : (
                <ReconcileSummary r={r} broker={broker} auto={auto} asOf={view.statement?.asOf} />
            )}
            {view.markGaps.length > 0 && (
                <div className="px-4 pb-3 text-[13px] tabular-nums" data-mark-gaps>
                    <p className="font-semibold text-down">{t('markGapTitle')}</p>
                    <ul className="text-down">
                        {view.markGaps.map((g) => (
                            <li key={g.symbol} data-mark-gap={g.symbol}>{t('markGapRow', { symbol: g.symbol, mark: g.mark.toFixed(4), close: g.close.toFixed(4), diff: `${g.diffPct > 0 ? '+' : ''}${g.diffPct.toFixed(2)}` })}</li>
                        ))}
                    </ul>
                </div>
            )}
            {view.history.length > 0 && (
                <div className="px-4 pb-4 text-[13px] tabular-nums">
                    <p className="mb-1 font-semibold">{t('historyTitle', { count: view.history.length })}</p>
                    <table className="w-full" data-reconcile-history>
                        <thead className="text-[12px] text-faint"><tr><th className="text-start font-medium">{t('historyDate')}</th><th className="text-start font-medium">{t('historyShares')}</th><th className="text-end font-medium">{t('historyCash')}</th></tr></thead>
                        <tbody>
                            {view.history.map((h) => (
                                <tr key={`${h.asOf}-${h.recordedAt}`} className="border-t border-line" data-history-row={h.asOf}>
                                    <td className="py-1">{h.asOf}</td>
                                    <td className={`py-1 ${h.sharesOk ? '' : 'text-down'}`}>{h.missingPositions ? '—' : h.sharesOk ? t('historySharesOk') : t('historySharesBad')}</td>
                                    <td className={`py-1 text-end ${h.cashDiffCents || h.settledDiffCents ? 'text-down' : ''}`}>
                                        {h.missingCash ? '—' : formatCents(h.cashDiffCents)}
                                        {h.settledDiffCents != null && <div>{t('settledCash')} {formatCents(h.settledDiffCents)}</div>}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </>
    );
}

// /ledger (R10, R60; redrawn for the 2026-12-16 backlog, mockup v3 2026-12-17). Only shows: every way data comes in
// is on Profile → Brokers & records. On top the formula "All = <Portfolio> + <Portfolio>" (the user's names, as many as
// there are; not drawn with only one), each card with total return, cash, this month, holdings, 30 days and its data
// status; a click shows that view at once (every view is on the page, the switch is in the browser). Each view is a
// dashboard of pictures (components/ledger/LedgerDashboard.tsx). Under them, per Portfolio: data status, its
// reconciliation, the holdings table, records and entry audits; pending events last.
export default async function LedgerPage({ searchParams }: { searchParams: Promise<{ account?: string; tab?: string }> }) {
    const t = await getTranslations('LedgerPage');
    const locale = await getLocale();
    const timeZone = await getTimeZone();
    const { account, tab } = await searchParams;
    const f = await getTranslations('Finance');
    // R56: the fill quality marker on each buy (the same numbers as /performance; stored IEX averages only, no fetch)
    const [ledgers, ibkrStatus, pendingEvents, stockSymbols, quality, guide] = await Promise.all([getLedgers(), getIbkrStatus(), getPendingEvents(), getStockSymbols().catch(() => [] as string[]), getFillQuality(false).catch(() => null), getOrderGuide('').catch(() => null)]);
    const reserved = guide?.failed || !guide ? null : Object.values(guide.reservations ?? {}).reduce((a, b) => a + b, 0);
    const selected = ledgers.find((v) => v.account === account) ?? null;
    const shown = ledgers;
    const marks: Record<string, FillMark> = Object.fromEntries((quality?.rows ?? []).map((r) => [r.id, { vsOpenPct: r.vsOpenPct, vsTypicalPct: r.vsTypicalPct, vsIexPct: r.vsIexPct, limit: r.limit, withinLimit: r.withinLimit, savingsCents: r.savingsCents }]));
    const symbolsOf = (v: LedgerView) => Object.keys(v.holdings.positions).sort();
    const everHeld = [...new Set(ledgers.flatMap((v) => v.entries.flatMap((e) => (e.kind === 'fill' && e.symbol ? [e.symbol.toUpperCase()] : []))))];
    const allSymbols = [...new Set([...ledgers.flatMap(symbolsOf), ...everHeld])];
    const heldOf = (v: LedgerView) => symbolsOf(v).filter((s) => v.holdings.positions[s] !== 0);
    // R26: fills of planned stocks are audited as their own group, so they don't blend into the ETF result
    const isStock = new Set(stockSymbols);
    const fillsOf = (v: LedgerView, stocks: boolean) => v.entries.flatMap((e) => (e.kind === 'fill' && e.price > 0 && e.amountCents < 0 && !e.reinvestment && isStock.has(e.symbol) === stocks ? [{ date: e.effectiveDate, symbol: e.symbol, price: e.price, qty: e.qty }] : []));
    const stockAuditOf = (v: LedgerView) => {
        const fills = fillsOf(v, true);
        return fills.some((f) => f.qty > 0) ? getEntryAudit(fills) : Promise.resolve(null);
    };
    const today = nowInNewYork().date;
    const firstEntry = ledgers.flatMap((v) => v.entries.map((e) => e.effectiveDate)).reduce((m, d) => (d < m ? d : m), today);
    // the stored daily closes since the first record: the value-vs-money-in line and the 30-day pictures. storedOnly:
    // a symbol sold long ago is not stored, and rendering the page must not spend Tiingo requests on it (the line uses
    // its fill price instead, lib/ledger/dashboard.ts)
    const closesOf = async (s: string): Promise<[string, Close[]]> => {
        const r = await getDailyBarsResult(s, firstEntry, { storedOnly: true }).catch(() => null);
        return [s, (r?.bars ?? []).filter((b) => b.close > 0).map((b) => ({ date: b.date, close: b.close }))];
    };
    const [prices, dividends, audits, stockAudits, closeList] = await Promise.all([
        getLedgerPrices(allSymbols),
        getDividendSnapshots([...new Set(shown.flatMap(heldOf))]).catch(() => ({})),
        Promise.all(shown.map((v) => getEntryAudit(fillsOf(v, false)))),
        Promise.all(shown.map(stockAuditOf)),
        Promise.all(allSymbols.map(closesOf)),
    ]);
    const closes: Record<string, Close[]> = Object.fromEntries(closeList);
    const dates = tradingDates(closes).filter((d) => d <= today);
    const values = new Map(ledgers.map((v) => [v.account, valueLedger(v.entries, prices.prices)]));
    const nextEx = Object.fromEntries(shown.flatMap(heldOf).map((s) => {
        const d = (dividends as Record<string, { nextExDate: string | null; nextEstimated: boolean }>)[s];
        return [s, d?.nextExDate ? { date: d.nextExDate, estimated: d.nextEstimated } : null];
    }));
    const asOf = Object.entries(prices.asOf).filter(([symbol]) => ledgers.some(v => (v.holdings.positions[symbol] ?? 0) !== 0)).map(([, date]) => date).sort()[0] ?? null;
    const localToday = displayDay(new Date(), timeZone);
    const when = (iso: string) => {
        const d = new Date(iso);
        return displayDay(d, timeZone) === localToday ? t('dataStatus.today', { time: d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }) }) : d.toLocaleString(locale, whenFormat(timeZone));
    };
    const money = (n: number | null) => (n === null ? '—' : formatCents(n));
    const signed = (n: number | null) => (n === null ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${formatCents(Math.abs(n))}`);
    const tone = (n: number | null) => (!n ? '' : n > 0 ? 'text-up' : 'text-down');

    const cameOf = (v: LedgerView): DataCame => {
        if (v.portfolio.source === 'ibkr_flex') {
            if (!ibkrStatus.connected) return { kind: 'notConnected' };
            return ibkrStatus.lastSyncAt ? { kind: 'pulled', at: ibkrStatus.lastSyncAt, ok: ibkrStatus.lastSyncOk !== false } : { kind: 'neverPulled' };
        }
        if (v.portfolio.source === 'schwab_csv') return v.lastImport ? { kind: 'imported', at: v.lastImport.at } : { kind: 'neverImported' };
        return { kind: 'manual' };
    };
    const checkOf = (v: LedgerView): CheckState => reconciliationCheck(v.reconcile, v.reconciledThisMonth);
    const inputs: PortfolioInput[] = ledgers.map((v, index) => ({
        id: v.account, name: v.portfolio.name, source: v.portfolio.source, role: v.portfolio.role, index,
        entries: v.entries.map((e) => ({ ...e, type: e.kind === 'cash_flow' ? e.type : undefined })),
        value: values.get(v.account)!,
        history: valueHistory(v.entries, closes, dates),
        reconcileHistory: v.history,
        check: checkOf(v),
        came: cameOf(v),
    }));
    const qualityRows = (quality?.rows ?? []).map((r) => ({ account: r.account, symbol: r.symbol, date: r.date, withinLimit: r.withinLimit, vsOpenPct: r.vsOpenPct, savingsCents: r.savingsCents }));
    const common = { closes, asOf, today, quality: qualityRows, isStock: (s: string) => isStock.has(s), nextEx };
    const allView = buildView({ key: null, name: t('totals.all'), source: null, list: inputs, ...common });
    const views = inputs.map((p) => buildView({ key: p.id, name: p.name, source: p.source, list: [p], ...common }));
    const profileOf = (p: { id: string; source: string }) => brokerImportHref(p.id, p.source);
    const single = ledgers.length === 1;

    const holdingsPanel = (v: LedgerView) => (
        <details open className="hatch" data-holdings-table={v.account}>
            <summary className="section-head cursor-pointer"><span className="section-title">{t('dash.holdingsTable')}</span></summary>
            <ValueTable value={values.get(v.account)!} prices={prices} nextEx={Object.fromEntries(heldOf(v).map((s) => [s, nextEx[s] ?? null]))} />
        </details>
    );
    const reconcilePanel = (v: LedgerView, auto: boolean) => (
        <Panel id={`reconcile-${v.account}`} title={t('reconcileTitle', { name: v.portfolio.name })} sub={v.statement ? t('reconcileSub', { date: v.statement.asOf }) : t('reconcileNone')} info={t('reconcileAsOf')} guide="reconcile">
            <ReconcileTable view={v} t={t} auto={auto} />
        </Panel>
    );
    const recordPanels = (audit: Awaited<ReturnType<typeof getEntryAudit>>, stockAudit: Awaited<ReturnType<typeof getEntryAudit>> | null) => (
        <>
            <div className="grid items-start gap-3 xl:grid-cols-2">
                <Panel title={t('audit.title')} info={<><TipText>{t('audit.sub')}</TipText><TipText>{t('audit.note')}</TipText></>} guide="entry-audit">
                    <EntryAuditCard audit={audit} />
                </Panel>
                {stockAudit && (
                    <Panel title={t('audit.stockTitle')} info={<><TipText>{t('audit.stockSub')}</TipText><TipText>{t('audit.stockInfo')}</TipText><TipText>{t('audit.note')}</TipText></>} guide="entry-audit">
                        <EntryAuditCard audit={stockAudit} />
                    </Panel>
                )}
            </div>
        </>
    );
    // Backlog 2026-12-16: data comes in on Profile → Brokers & records; here one line says when it last came in and
    // whether the last reconciliation matched, with a link to where it is entered.
    const dataStatus = (p: PortfolioInput) => (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[12.5px]" data-data-status={p.id}>
            <span className="text-faint">{t('dataStatus.label')}</span>
            <span className={cameBad(p.came) ? 'text-down' : ''}>{cameText(t, p.came, when)}</span>
            <span className="text-faint">·</span>
            <span className={p.check === 'reconciled' ? 'text-up' : 'text-down'} data-check={p.check}>{t(`dataStatus.${p.check}`)}</span>
            <a href={profileOf(p)} className="ms-auto text-faint underline underline-offset-2">{t('dataStatus.goProfile')}</a>
        </p>
    );
    const sections = shown.map((v, i) => (
        <AccountSection key={v.account} id={v.account}>
            <TabContent name="reconcile">
                <h2 id={`portfolio-${v.account}`} className="section-title mt-2 flex items-baseline gap-2 px-1">
                {v.portfolio.name}<span className="text-[12px] font-normal text-faint">{t(`sources.${v.portfolio.source}`)}</span>
                </h2>
                {dataStatus(inputs[i])}
                {reconcilePanel(v, v.portfolio.source === 'ibkr_flex')}
            </TabContent>
            <TabContent name="positions">
                <h2 className="section-title px-1">{v.portfolio.name}</h2>
                {holdingsPanel(v)}
                {recordPanels(audits[i], stockAudits[i])}
            </TabContent>
        </AccountSection>
    ));

    // One card of the formula row: name and how data comes in, account value, then total return (after withholding),
    // cash to invest, this month and holdings, with the 30-day line and the data status underneath.
    const card = (href: string, id: string | null, view: typeof allView, subTitle: string, status: { text: string; ok: boolean }, index: number | null) => (
        <AccountCard key={id ?? 'all'} id={id} href={href}>
            <span className="flex items-start justify-between gap-3">
                <span className="min-w-0"><b className="block truncate text-[15px]">{view.name}</b><span className="text-[12px] text-faint">{subTitle}</span></span>
                <span className="num text-[22px] font-bold leading-none whitespace-nowrap" data-card-value>{money(view.valueCents)}</span>
            </span>
            <span className="grid grid-cols-2 @min-[490px]:grid-cols-[1.4fr_1fr_1fr_0.6fr] gap-2 border-t border-line pt-2.5 text-[12.5px]">
                <span className="min-w-0"><span className="block text-[11.5px] text-faint">{t('dash.totalReturn')}</span><b className={`whitespace-nowrap ${tone(view.totalReturnCents)}`}>{signed(view.totalReturnCents)}</b>{view.totalReturnPct !== null && <small className={`block whitespace-nowrap ${tone(view.totalReturnCents)}`}>{`${view.totalReturnPct > 0 ? '+' : view.totalReturnPct < 0 ? '−' : ''}${Math.abs(view.totalReturnPct).toFixed(2)}%`}</small>}</span>
                <span className="min-w-0"><span className="block text-[11.5px] text-faint">{t('totals.cash')}</span><b className="whitespace-nowrap" data-card-cash>{formatCents(view.cashCents)}</b></span>
                <span className="min-w-0"><span className="block text-[11.5px] text-faint">{t('dash.thisMonth')}</span><b className={`whitespace-nowrap ${tone(view.monthCents)}`}>{signed(view.monthCents)}</b></span>
                <span className="min-w-0"><span className="block text-[11.5px] text-faint">{t('dash.holdingsCount')}</span><b>{t('dash.count', { count: view.holdingsCount })}</b></span>
            </span>
            <span className="flex flex-wrap items-center justify-between gap-2">
                <span className={`flex min-w-0 items-center gap-1.5 text-[12px] ${status.ok ? 'text-faint' : 'text-warn'}`} data-card-status>
                    <i className="size-1.5 shrink-0 rounded-full" style={{ background: status.ok ? 'var(--up)' : 'var(--warn)' }} />
                    <span className="break-words">{status.text}</span>
                </span>
                <Sparkline values={view.spark} color={index === null ? 'var(--brand)' : colorsOf(index)[0]} width={110} height={24} />
            </span>
        </AccountCard>
    );
    const pendingChecks = inputs.filter((p) => !statusOk(p.came, p.check)).length;

    const rows = inputs.map((p, i) => ({ id: p.id, name: p.name, source: p.source,
        check: !statusOk(p.came, p.check) || !!ledgers[i].incompleteImport || !!ledgers[i].reviewItems?.length }));
    const entries = ledgers.flatMap(v => v.entries.map(e => ({ ...e, account: v.account, portfolioName: v.portfolio.name })))
        .sort((a, b) => b.postedDate.localeCompare(a.postedDate));
    return (
        <AccountSwitchProvider initial={selected?.account ?? null} ids={ledgers.map((v) => v.account)}>
            <Workspace page="ledger" initial={tab} selection={<PortfolioBar rows={rows} />} action={<LedgerActions rows={rows} />}>
            {ledgers.length === 0 && <p className="card p-4 text-[13px] text-faint">{t('noPortfolios')}</p>}
                {ledgers.map(v => (
                    <AccountSection key={v.account} id={v.account}>
                        <div className="finance-alerts">
                            {v.incompleteImport && <p role="alert" className="text-warn">{t('incompleteBatch', { name: v.portfolio.name })}</p>}
                            {v.estimatedCost?.length && <p role="alert" className="text-warn">{t('estimatedCost', { name: v.portfolio.name, symbols: v.estimatedCost.join(', ') })}</p>}
                            {v.missingBasis?.length && <p role="alert" className="text-warn">{t('missingBasis', { name: v.portfolio.name, symbols: v.missingBasis.join(', ') })}</p>}
                            {!!v.receivableCents && <p>{t('receivable', { name: v.portfolio.name, amount: (v.receivableCents / 100).toFixed(2) })}</p>}
                        </div>
                        {!!v.reviewItems?.length && <TabContent name="reconcile">
                            <ImportReview account={v.account} name={v.portfolio.name} items={v.reviewItems} />
                        </TabContent>}
                    </AccountSection>
                ))}
                {!single && <AccountView id={null}>
                    <LedgerDashboard view={allView} reserved={reserved} profileHref="/profile?tab=broker"
                        receivable={ledgers.reduce((sum, v) => sum + (v.receivableCents ?? 0), 0)} plan={inputs.some(p => p.role === 'etf')} />
                </AccountView>}
                {views.map((view, i) => (
                <AccountView key={view.key} id={view.key} also={single}>
                    <LedgerDashboard view={view} reserved={inputs[i].role === 'etf' ? reserved : 0} profileHref={profileOf(inputs[i])} receivable={ledgers[i].receivableCents} plan={inputs[i].role === 'etf'} />
                </AccountView>
            ))}
                <TabContent name="assets">
                    {!single && ledgers.length > 0 && <h2 className="section-title px-1">{f('comparison')}</h2>}
                {!single && ledgers.length > 0 && (
                    <nav className="flex items-stretch gap-2 overflow-x-auto p-0.5 pb-1" aria-label={t('totals.all')} data-testid="account-cards">
                        {card('/ledger', null, allView, t('dash.allSub'), { text: pendingChecks ? t('dash.allStatusPending', { count: ledgers.length, pending: pendingChecks }) : t('dash.allStatusOk', { count: ledgers.length }), ok: pendingChecks === 0 }, null)}
                        {inputs.map((p, i) => (
                            <span key={p.id} className="contents">
                                <span className="self-center px-0.5 text-[22px] font-light text-faint" aria-hidden="true">{i === 0 ? '=' : '+'}</span>
                                {card(`/ledger?account=${encodeURIComponent(p.id)}`, p.id, views[i], t(`sources.${p.source}`), { text: `${cameText(t, p.came, when)} · ${t(`dataStatus.${p.check}`)}`, ok: statusOk(p.came, p.check) }, p.index)}
                            </span>
                        ))}
                    </nav>
                )}
                </TabContent>
                <TabContent name="records">
                    <LedgerRecords entries={entries} marks={marks} />
                    {ledgers.map(v => v.pendingEntries?.length ? (
                        <AccountSection key={v.account} id={v.account}>
                            <Panel title={v.portfolio.name + ' · ' + t('pendingEntries')} sub={t('pendingEntriesHelp')}>
                                <EntryList entries={v.pendingEntries} marks={marks} portfolioName={v.portfolio.name} />
                            </Panel>
                        </AccountSection>
                    ) : null)}
                </TabContent>
                <TabContent name="reconcile">
                    {!!pendingEvents.length && <p className="finance-note">{f('pendingGlobal')}</p>}
                <Panel id="pending-events" title={t('pendingEventsTitle')} sub={t('pendingEventsSub', { count: pendingEvents.length })}>
                    <PendingEventsCard events={pendingEvents} />
                </Panel>
                </TabContent>
                {sections}
            </Workspace>
        </AccountSwitchProvider>
    );
}
