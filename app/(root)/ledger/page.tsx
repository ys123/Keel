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
import { getLedgers, type LedgerView } from '@/lib/actions/ledger.actions';
import { AccountCard, AccountSection, AccountSwitchProvider } from '@/components/ledger/AccountSwitch';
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
    const broker = view.portfolio.name;
    const r = view.reconcile;
    return (
        <>
            {!view.reconciledThisMonth && <p className="px-4 pt-3 text-[13px] font-semibold text-down" data-not-reconciled>{t('notReconciledThisMonth')}</p>}
            {!r ? <p className="p-4 text-[13px] text-faint">{auto ? t('reconcileHelpIbkr') : t('reconcileHelp')}</p> : (
                <div className="p-4 text-[13px] tabular-nums">
                    <p className={`mb-2 font-semibold ${r.ok ? 'text-up' : 'text-down'}`}>{r.ok ? t('reconcileOk') : t('reconcileBad')}</p>
                    <table className="w-full">
                        <thead className="text-faint"><tr><th className="text-start font-medium">{t('symbol')}</th><th className="text-end font-medium">{t('ledger')}</th><th className="text-end font-medium">{auto ? broker : t('statement')}</th><th className="text-end font-medium">{t('diff')}</th></tr></thead>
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

// /ledger (R10, R60): a card per Portfolio on top ("All" + each one in use, ?account=<id> picks one), then one section
// per Portfolio shown: holdings, how its data comes in (IBKR Flex pull, Schwab CSV import, or nothing for a manual
// one), its reconciliation, entries and entry audits. Nothing is mixed between Portfolios; "All" adds them up.
export default async function LedgerPage({ searchParams }: { searchParams: Promise<{ account?: string }> }) {
    const t = await getTranslations('LedgerPage');
    const tIbkr = await getTranslations('Ibkr');
    const tCron = await getTranslations('CronLastRun');
    const locale = await getLocale();
    const { account } = await searchParams;
    // R56: the fill quality marker on each buy (the same numbers as /performance; stored IEX averages only, no fetch)
    const [ledgers, ibkrStatus, pendingEvents, stockSymbols, quality] = await Promise.all([getLedgers(), getIbkrStatus(), getPendingEvents(), getStockSymbols().catch(() => [] as string[]), getFillQuality(false).catch(() => null)]);
    const selected = ledgers.find((v) => v.account === account) ?? null;
    // Every Portfolio's section is rendered; the cards on top show or hide them on the client (AccountSwitch)
    const shown = ledgers;
    const marks: Record<string, FillMark> = Object.fromEntries((quality?.rows ?? []).map((r) => [r.id, { vsOpenPct: r.vsOpenPct, vsTypicalPct: r.vsTypicalPct, vsIexPct: r.vsIexPct, limit: r.limit, withinLimit: r.withinLimit, savingsCents: r.savingsCents }]));
    const symbolsOf = (v: LedgerView) => Object.keys(v.holdings.positions).sort();
    const allSymbols = [...new Set(ledgers.flatMap(symbolsOf))];
    const heldOf = (v: LedgerView) => symbolsOf(v).filter((s) => v.holdings.positions[s] !== 0);
    // R26: fills of planned stocks are audited as their own group, so they don't blend into the ETF result
    const isStock = new Set(stockSymbols);
    const fillsOf = (v: LedgerView, stocks: boolean) => v.entries.flatMap((e) => (e.kind === 'fill' && e.price > 0 && isStock.has(e.symbol) === stocks ? [{ date: e.effectiveDate, symbol: e.symbol, price: e.price, qty: e.qty }] : []));
    const stockAuditOf = (v: LedgerView) => {
        const fills = fillsOf(v, true);
        return fills.some((f) => f.qty > 0) ? getEntryAudit(fills) : Promise.resolve(null);
    };
    const [prices, dividends, audits, stockAudits] = await Promise.all([
        getLedgerPrices(allSymbols),
        getDividendSnapshots([...new Set(shown.flatMap(heldOf))]).catch(() => ({})),
        Promise.all(shown.map((v) => getEntryAudit(fillsOf(v, false)))),
        Promise.all(shown.map(stockAuditOf)),
    ]);
    const values = new Map(ledgers.map((v) => [v.account, valueLedger(v.entries, prices.prices)]));
    const total = sumTotals(ledgers.map((v) => values.get(v.account)!.totals));
    const totalCash = ledgers.reduce((sum, v) => sum + values.get(v.account)!.cashCents, 0);
    // Next ex-date per holding, from the stored Tiingo history (estimated from the usual gap unless already listed)
    const nextExOf = (v: LedgerView) => Object.fromEntries(heldOf(v).map((s) => {
        const d = (dividends as Record<string, { nextExDate: string | null; nextEstimated: boolean }>)[s];
        return [s, d?.nextExDate ? { date: d.nextExDate, estimated: d.nextEstimated } : null];
    }));
    const when = (iso: string) => new Date(iso).toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const money = (n: number | null) => (n === null ? '—' : formatCents(n));
    const signed = (n: number | null) => (n === null ? '—' : `${n > 0 ? '+' : ''}${formatCents(n)}`);
    const tone = (n: number | null) => (!n ? '' : n > 0 ? 'text-up' : 'text-down');

    // R52: each Portfolio reads top to bottom as "result → data in → check → records": holdings and cash, then how its
    // data comes in (IBKR Flex pulls itself; a CSV is imported, with its classification rules right after the import
    // and the numbers the broker shows; a manual one only has those numbers), the reconciliation that checks it, the
    // entries, and the two entry audits together.
    const holdingsPanel = (v: LedgerView) => (
        <Panel title={t('holdingsTitle')} info={<><TipText>{t('holdingsSub')}</TipText><TipText>{t('value.closeNote')}</TipText></>} guide="ledger">
            <ValueTable value={values.get(v.account)!} prices={prices} nextEx={nextExOf(v)} />
        </Panel>
    );
    const reconcilePanel = (v: LedgerView, auto: boolean) => (
        <Panel id={`reconcile-${v.account}`} title={t('reconcileTitle', { name: v.portfolio.name })} sub={v.statement ? t('reconcileSub', { date: v.statement.asOf }) : t('reconcileNone')} info={t('reconcileAsOf')} guide="reconcile">
            <ReconcileTable view={v} t={t} auto={auto} />
        </Panel>
    );
    const recordPanels = (v: LedgerView, audit: Awaited<ReturnType<typeof getEntryAudit>>, stockAudit: Awaited<ReturnType<typeof getEntryAudit>> | null) => (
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
    const dataIn = async (v: LedgerView) => {
        if (v.portfolio.source === 'ibkr_flex') {
            return (
                <Panel title={t('ibkrPullTitle')} sub={ibkrStatus.connected ? <CronLastRun at={ibkrStatus.lastCronAt} usual={tCron('ibkrTime')} /> : t('ibkrNotConnected')} info={<><TipText>{t('ibkrPullInfo')}</TipText><TipText>{tIbkr('uploadHelp')}</TipText></>} guide="ibkr">
                    <div className="p-4">
                        <IbkrSyncControls status={ibkrStatus} upload />
                    </div>
                </Panel>
            );
        }
        const statement = (
            <Panel title={t('statementTitle')} info={t('statementHelp')} guide="reconcile">
                <StatementForm account={v.account} symbols={symbolsOf(v).length ? symbolsOf(v) : await basketInForce()} />
            </Panel>
        );
        if (v.portfolio.source === 'manual') return statement;
        return (
            <div className="flex min-w-0 flex-col gap-3">
                <Panel
                    title={t('importTitle')}
                    sub={v.lastImport ? t('lastImport', { time: when(v.lastImport.at), added: v.lastImport.added, skipped: v.lastImport.skipped }) : t('neverImported')}
                    info={t('importHelp')}
                    guide="schwab-import"
                >
                    <LedgerImport portfolioId={v.account} />
                </Panel>
                {v.rules.length > 0 && (
                    <Panel title={t('rulesTitle')}>
                        <ul className="row-list text-[13px]">
                            {v.rules.map((rule) => (
                                <li key={rule.action} className="flex justify-between px-3.5 py-2"><span>{rule.action}</span><span className="text-faint">{t(`types.${rule.type}`)}</span></li>
                            ))}
                        </ul>
                    </Panel>
                )}
                {statement}
            </div>
        );
    };
    const sections = await Promise.all(shown.map(async (v, i) => (
        <AccountSection key={v.account} id={v.account}>
            <h2 id={`portfolio-${v.account}`} className="section-title mt-2 flex items-baseline gap-2 px-1">
                {v.portfolio.name}<span className="text-[12px] font-normal text-faint">{t(`sources.${v.portfolio.source}`)}</span>
            </h2>
            {holdingsPanel(v)}
            <div className="grid items-start gap-3 xl:grid-cols-[minmax(320px,420px)_minmax(0,1fr)]">
                {await dataIn(v)}
                {reconcilePanel(v, v.portfolio.source === 'ibkr_flex')}
            </div>
            {recordPanels(v, audits[i], stockAudits[i])}
        </AccountSection>
    )));
    const card = (href: string, id: string | null, title: string, subTitle: string, value: number | null, cash: number, ret: number | null) => (
        <AccountCard key={id ?? 'all'} id={id} href={href}>
            <span className="flex items-baseline justify-between gap-2"><b className="text-[14px]">{title}</b><span className="text-[11.5px] text-faint">{subTitle}</span></span>
            <span className="num text-[18px] font-bold" data-card-value>{money(value)}</span>
            <span className="text-faint">{t('totals.cash')} <span className="num" data-card-cash>{formatCents(cash)}</span></span>
            <span className={tone(ret)}>{t('totals.totalReturn')} <span className="num">{signed(ret)}</span></span>
        </AccountCard>
    );

    return (
        <AccountSwitchProvider initial={selected?.account ?? null} ids={ledgers.map((v) => v.account)}>
        <div className="flex flex-col gap-3">
            {ledgers.length === 0 && <p className="card p-4 text-[13px] text-faint">{t('noPortfolios')}</p>}
            <section className="hatch">
                <nav className="flex gap-2 overflow-x-auto p-0.5 pb-1" aria-label={t('totals.all')} data-testid="account-cards">
                    {card('/ledger', null, t('totals.all'), t('totals.allSub', { count: ledgers.length }), total.accountValueCents, totalCash, total.totalReturnCents)}
                    {ledgers.map((v) => {
                        const value = values.get(v.account)!;
                        return card(`/ledger?account=${encodeURIComponent(v.account)}`, v.account, v.portfolio.name, t(`sources.${v.portfolio.source}`), value.totals.accountValueCents, value.cashCents, value.totals.totalReturnCents);
                    })}
                </nav>
            </section>

            {sections}

            {/* Low-frequency: a hand-entered row, and events waiting for a yes (the Overview status bar says when) */}
            <div className="mt-2 grid items-start gap-3 xl:grid-cols-2">
                <Panel title={t('manualTitle')} info={t('manualSub')}>
                    <ManualEntryForm portfolios={ledgers.map((v) => ({ id: v.account, name: v.portfolio.name }))} initial={selected?.account ?? ledgers.find((v) => v.portfolio.role === 'etf')?.account} />
                </Panel>
                <Panel id="pending-events" title={t('pendingEventsTitle')} sub={t('pendingEventsSub', { count: pendingEvents.length })}>
                    <PendingEventsCard events={pendingEvents} />
                </Panel>
            </div>
        </div>
        </AccountSwitchProvider>
    );
}
