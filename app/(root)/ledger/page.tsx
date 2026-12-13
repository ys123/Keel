import { getLocale, getTranslations } from 'next-intl/server';
import Panel from '@/components/Panel';
import { TipText } from '@/components/ui/info-tip';
import LedgerImport from '@/components/ledger/LedgerImport';
import StatementForm from '@/components/ledger/StatementForm';
import ManualEntryForm from '@/components/ledger/ManualEntryForm';
import EntryList, { type FillMark } from '@/components/ledger/EntryList';
import { getFillQuality } from '@/lib/review/store';
import ValueTable from '@/components/ledger/ValueTable';
import EntryAuditCard from '@/components/ledger/EntryAuditCard';
import PendingEventsCard from '@/components/ledger/PendingEventsCard';
import { getPendingEvents } from '@/lib/actions/events.actions';
import { getEntryAudit } from '@/lib/market/entry-audit';
import { getStockSymbols } from '@/lib/actions/stock-plan.actions';
import { getLedger, type LedgerView } from '@/lib/actions/ledger.actions';
import { getIbkrStatus } from '@/lib/actions/ibkr.actions';
import IbkrSyncControls from '@/components/ibkr/IbkrSyncControls';
import CronLastRun from '@/components/CronLastRun';
import { basketInForce } from '@/lib/market/is-fund';
import { formatCents } from '@/lib/ledger/money';
import { getLedgerPrices } from '@/lib/ledger/prices';
import { sumTotals, valueLedger } from '@/lib/ledger/value';
import { getDividendSnapshots } from '@/lib/actions/dividends.actions';

export async function generateMetadata() {
    const t = await getTranslations('LedgerPage');
    return { title: `${t('metaTitle')} | OpenStock` };
}

type Translate = Awaited<ReturnType<typeof getTranslations<'LedgerPage'>>>;

function ReconcileTable({ view, t, auto }: { view: LedgerView; t: Translate; auto: boolean }) {
    const r = view.reconcile;
    return (
        <>
            {!view.reconciledThisMonth && <p className="px-4 pt-3 text-[13px] font-semibold text-down" data-not-reconciled>{t('notReconciledThisMonth')}</p>}
            {!r ? <p className="p-4 text-[13px] text-faint">{auto ? t('reconcileHelpIbkr') : t('reconcileHelp')}</p> : (
                <div className="p-4 text-[13px] tabular-nums">
                    <p className={`mb-2 font-semibold ${r.ok ? 'text-up' : 'text-down'}`}>{r.ok ? t('reconcileOk') : t('reconcileBad')}</p>
                    <table className="w-full">
                        <thead className="text-faint"><tr><th className="text-start font-medium">{t('symbol')}</th><th className="text-end font-medium">{t('ledger')}</th><th className="text-end font-medium">{auto ? 'IBKR' : t('statement')}</th><th className="text-end font-medium">{t('diff')}</th></tr></thead>
                        <tbody>
                            {r.positions.map((p) => (
                                <tr key={p.symbol} className={p.diff ? 'text-down' : ''}><td>{p.symbol}</td><td className="text-end">{p.ledger}</td><td className="text-end">{p.statement}</td><td className="text-end">{p.diff}</td></tr>
                            ))}
                            <tr className={Math.abs(r.cash.diff) > 1 ? 'text-down' : ''}><td>{t('cash')}</td><td className="text-end">{formatCents(r.cash.ledger)}</td><td className="text-end">{formatCents(r.cash.statement)}</td><td className="text-end">{formatCents(r.cash.diff)}</td></tr>
                        </tbody>
                    </table>
                </div>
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
                                    <td className={`py-1 ${h.sharesOk ? '' : 'text-down'}`}>{h.sharesOk ? t('historySharesOk') : t('historySharesBad')}</td>
                                    <td className={`py-1 text-end ${Math.abs(h.cashDiffCents) > 1 ? 'text-down' : ''}`}>{`${h.cashDiffCents > 0 ? '+' : ''}${formatCents(h.cashDiffCents)}`}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </>
    );
}

// /ledger (R10): one section per account, IBKR (pulled daily through Flex) and Charles Schwab (CSV import). Each has its
// own holdings, cash, flows, entry audit and reconciliation; nothing is mixed between them. The row on top adds the two.
export default async function LedgerPage() {
    const t = await getTranslations('LedgerPage');
    const tIbkr = await getTranslations('Ibkr');
    const tCron = await getTranslations('CronLastRun');
    const locale = await getLocale();
    // R56: the fill quality marker on each buy (the same numbers as /performance; stored IEX averages only, no fetch)
    const [schwab, ibkr, ibkrStatus, pendingEvents, stockSymbols, quality] = await Promise.all([getLedger('schwab'), getLedger('ibkr'), getIbkrStatus(), getPendingEvents(), getStockSymbols().catch(() => [] as string[]), getFillQuality(false).catch(() => null)]);
    const marks: Record<string, FillMark> = Object.fromEntries((quality?.rows ?? []).map((r) => [r.id, { vsOpenPct: r.vsOpenPct, vsTypicalPct: r.vsTypicalPct, vsIexPct: r.vsIexPct, limit: r.limit, withinLimit: r.withinLimit, savingsCents: r.savingsCents }]));
    const symbolsOf = (v: LedgerView) => Object.keys(v.holdings.positions).sort();
    const allSymbols = [...new Set([...symbolsOf(schwab), ...symbolsOf(ibkr)])];
    const heldOf = (v: LedgerView) => symbolsOf(v).filter((s) => v.holdings.positions[s] !== 0);
    // R26: fills of planned stocks are audited as their own group, so they don't blend into the ETF result
    const isStock = new Set(stockSymbols);
    const fillsOf = (v: LedgerView, stocks: boolean) => v.entries.flatMap((e) => (e.kind === 'fill' && e.price > 0 && isStock.has(e.symbol) === stocks ? [{ date: e.effectiveDate, symbol: e.symbol, price: e.price, qty: e.qty }] : []));
    const stockAuditOf = (v: LedgerView) => {
        const fills = fillsOf(v, true);
        return fills.some((f) => f.qty > 0) ? getEntryAudit(fills) : Promise.resolve(null);
    };
    const [prices, dividends, schwabAudit, ibkrAudit, schwabStockAudit, ibkrStockAudit] = await Promise.all([
        getLedgerPrices(allSymbols),
        getDividendSnapshots([...new Set([...heldOf(schwab), ...heldOf(ibkr)])]).catch(() => ({})),
        getEntryAudit(fillsOf(schwab, false)),
        getEntryAudit(fillsOf(ibkr, false)),
        stockAuditOf(schwab),
        stockAuditOf(ibkr),
    ]);
    const schwabValue = valueLedger(schwab.entries, prices.prices);
    const ibkrValue = valueLedger(ibkr.entries, prices.prices);
    const total = sumTotals([ibkrValue.totals, schwabValue.totals]);
    const totalCash = ibkrValue.cashCents + schwabValue.cashCents;
    // Next ex-date per holding, from the stored Tiingo history (estimated from the usual gap unless already listed)
    const nextExOf = (v: LedgerView) => Object.fromEntries(heldOf(v).map((s) => {
        const d = (dividends as Record<string, { nextExDate: string | null; nextEstimated: boolean }>)[s];
        return [s, d?.nextExDate ? { date: d.nextExDate, estimated: d.nextEstimated } : null];
    }));
    const when = (iso: string) => new Date(iso).toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const money = (n: number | null) => (n === null ? '—' : formatCents(n));
    const signed = (n: number | null) => (n === null ? '—' : `${n > 0 ? '+' : ''}${formatCents(n)}`);
    const tone = (n: number | null) => (!n ? '' : n > 0 ? 'text-up' : 'text-down');

    // R52: each account reads top to bottom as "result → data in → check → records": holdings and cash, then how its
    // data comes in (IBKR pulls itself; Schwab is imported, with its classification rules right after the import and
    // the numbers Schwab shows), the reconciliation that checks it, the entries, and the two entry audits together.
    const holdingsPanel = (v: LedgerView, value: typeof schwabValue) => (
        <Panel title={t('holdingsTitle')} info={<><TipText>{t('holdingsSub')}</TipText><TipText>{t('value.closeNote')}</TipText></>} guide="ledger">
            <ValueTable value={value} prices={prices} nextEx={nextExOf(v)} />
        </Panel>
    );
    const reconcilePanel = (v: LedgerView, auto: boolean) => (
        <Panel id={`reconcile-${v.account}`} title={auto ? t('reconcileTitleIbkr') : t('reconcileTitle')} sub={v.statement ? t('reconcileSub', { date: v.statement.asOf }) : t('reconcileNone')} info={t('reconcileAsOf')} guide="reconcile">
            <ReconcileTable view={v} t={t} auto={auto} />
        </Panel>
    );
    const recordPanels = (v: LedgerView, audit: typeof schwabAudit, stockAudit: typeof schwabAudit | null) => (
        <>
            <Panel title={t('entriesTitle')} sub={t('entriesSub', { count: v.entries.length })}>
                <EntryList entries={v.entries} marks={marks} />
            </Panel>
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

    return (
        <div className="flex flex-col gap-3">
            <section className="hatch">
                <div className="card grid grid-cols-2 gap-3 p-4 text-[13px] tabular-nums sm:grid-cols-4">
                    <div><p className="text-faint">{t('totals.accountValue')}</p><p className="num text-[20px] font-bold">{money(total.accountValueCents)}</p></div>
                    <div><p className="text-faint">{t('totals.cash')}</p><p className="num text-[20px] font-bold">{formatCents(totalCash)}</p></div>
                    <div><p className="text-faint">{t('totals.totalReturn')}</p><p className={`num text-[20px] font-bold ${tone(total.totalReturnCents)}`}>{signed(total.totalReturnCents)}</p></div>
                    <div className="text-faint">
                        <p>{t('totals.ibkr', { value: money(ibkrValue.totals.accountValueCents) })}</p>
                        <p>{t('totals.schwab', { value: money(schwabValue.totals.accountValueCents) })}</p>
                    </div>
                </div>
            </section>

            <h2 id="ibkr" className="section-title mt-2 px-1">IBKR</h2>
            {holdingsPanel(ibkr, ibkrValue)}
            <div className="grid items-start gap-3 xl:grid-cols-[minmax(320px,420px)_minmax(0,1fr)]">
                <Panel title={t('ibkrPullTitle')} sub={ibkrStatus.connected ? <CronLastRun at={ibkrStatus.lastSyncAt} usual={tCron('ibkrTime')} /> : t('ibkrNotConnected')} info={<><TipText>{t('ibkrPullInfo')}</TipText><TipText>{tIbkr('uploadHelp')}</TipText></>} guide="ibkr">
                    <div className="p-4">
                        <IbkrSyncControls status={ibkrStatus} upload />
                    </div>
                </Panel>
                {reconcilePanel(ibkr, true)}
            </div>
            {recordPanels(ibkr, ibkrAudit, ibkrStockAudit)}

            <h2 id="schwab" className="section-title mt-2 px-1">Charles Schwab</h2>
            {holdingsPanel(schwab, schwabValue)}
            <div className="grid items-start gap-3 xl:grid-cols-[minmax(320px,420px)_minmax(0,1fr)]">
                <div className="flex min-w-0 flex-col gap-3">
                    <Panel
                        title={t('importTitle')}
                        sub={schwab.lastImport ? t('lastImport', { time: when(schwab.lastImport.at), added: schwab.lastImport.added, skipped: schwab.lastImport.skipped }) : t('neverImported')}
                        info={t('importHelp')}
                        guide="schwab-import"
                    >
                        <LedgerImport />
                    </Panel>
                    {schwab.rules.length > 0 && (
                        <Panel title={t('rulesTitle')}>
                            <ul className="row-list text-[13px]">
                                {schwab.rules.map((rule) => (
                                    <li key={rule.action} className="flex justify-between px-3.5 py-2"><span>{rule.action}</span><span className="text-faint">{t(`types.${rule.type}`)}</span></li>
                                ))}
                            </ul>
                        </Panel>
                    )}
                    <Panel title={t('statementTitle')} info={t('statementHelp')} guide="reconcile">
                        <StatementForm symbols={symbolsOf(schwab).length ? symbolsOf(schwab) : await basketInForce()} />
                    </Panel>
                </div>
                {reconcilePanel(schwab, false)}
            </div>
            {recordPanels(schwab, schwabAudit, schwabStockAudit)}

            {/* Low-frequency: a hand-entered row, and events waiting for a yes (the Overview status bar says when) */}
            <div className="mt-2 grid items-start gap-3 xl:grid-cols-2">
                <Panel title={t('manualTitle')} info={t('manualSub')}>
                    <ManualEntryForm />
                </Panel>
                <Panel id="pending-events" title={t('pendingEventsTitle')} sub={t('pendingEventsSub', { count: pendingEvents.length })}>
                    <PendingEventsCard events={pendingEvents} />
                </Panel>
            </div>
        </div>
    );
}
