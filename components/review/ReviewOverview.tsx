'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AlertCircle, ClipboardCheck } from 'lucide-react';
import { toast } from '@/lib/toast';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { FinanceLink, TabLink } from '@/components/finance/Workspace';
import { brokerImportHref } from '@/lib/profile-tabs';
import { saveReceiptCheck } from '@/lib/actions/receipt.actions';
import type { CycleReview, FillQualityView } from '@/lib/review/store';
import type { MissedBuy } from '@/lib/review/fill-quality';
import { pendingWeeks, unresolvedCost, type ReturnPeriod } from '@/lib/review/overview';
import { hasValuationNotes, type ValuationNotes } from '@/lib/valuation-check';
import { fixedText } from '@/lib/ledger/money';

const dollars = (n: number | null, sign = false) => n == null ? '—' : (n < 0 ? '−' : sign && n > 0 ? '+' : '') + '$' +
    (Math.abs(n) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const color = (n: number | null) => n ? (n > 0 ? 'text-up' : 'text-down') : '';
// G6 C-17: a symbol link means that symbol exactly (QQQ must not trace into QQQI rows)
const records = (account?: string | null, symbol?: string, from?: string, to?: string) => '/ledger?' +
    new URLSearchParams({ tab: 'records', ...(account && { account }), ...(symbol && { symbol, exact: '1' }), ...(from && { from }), ...(to && { to }) });

type ReviewProps = {
    account?: string;
    plan?: { id: string; source: string };
    periods: ReturnPeriod[] | null;
    quality: FillQualityView | null;
    cycles: CycleReview | null;
    blocked: boolean;
    reviewDate?: string;
    /** G6 C-26: stale/missing valuation prices and unverified splits, labelled next to the conclusions */
    valuation?: ValuationNotes | null;
};

export function ValuationNote({ valuation }: { valuation?: ValuationNotes | null }) {
    const t = useTranslations('Finance');
    if (!hasValuationNotes(valuation)) return null;
    return <div className="finance-notice" data-valuation-note><AlertCircle /><div>
        {valuation.checkFailed && <p>{t('valuationCheckFailed')}</p>}
        {valuation.stale.length > 0 && <p>{t('valuationStaleLine', { items: valuation.stale.map((s) => `${s.symbol} · ${s.priceDate}`).join('；') })}</p>}
        {valuation.missing.length > 0 && <p>{t('valuationMissingLine', { symbols: valuation.missing.join(', ') })}</p>}
        {valuation.unverifiedSplits.length > 0 && <p>{t('valuationSplitLine', {
            items: valuation.unverifiedSplits.map((s) => t('valuationSplitItem', { symbol: s.symbol, date: s.date, factor: s.factor })).join('；'),
        })}</p>}
    </div></div>;
}

function Receipt({ row, account, source, checked }: { row: MissedBuy; account: string; source: string; checked: boolean }) {
    const [open, setOpen] = useState(false);
    const [busy, start] = useTransition();
    const router = useRouter();
    const t = useTranslations('Finance');
    const label = checked ? t('uncheck') : t('confirmNo');
    function save() {
        start(async () => {
            try {
                if (await saveReceiptCheck(account, row.date, row.symbol, !checked)) {
                    toast.success(t('saved'));
                    setOpen(false);
                } else toast.error(t('error'));
            } catch { toast.error(t('error')); }
            router.refresh();
        });
    }
    return <>
        <button type="button" className="btn" onClick={() => setOpen(true)}>{checked ? label : t('receipts')}</button>
        <Dialog open={open} onOpenChange={v => { if (!busy) setOpen(v); }}>
            <DialogContent>
                <DialogTitle>{row.date} · {row.symbol} · {label}</DialogTitle>
                <DialogDescription>{t('receiptInfo')}</DialogDescription>
                <div className="finance-inline">
                    <FinanceLink href={records(account, row.symbol, row.date)}>{t('checkLedger')}</FinanceLink>
                    <FinanceLink href={brokerImportHref(account, source)}>{t('import')}</FinanceLink>
                </div>
                <DialogFooter>
                    <button className="btn" disabled={busy} onClick={() => setOpen(false)}>{t('cancel')}</button>
                    <button className="btn btn-primary" disabled={busy} onClick={save}>{label}</button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    </>;
}

export function Receipts({ plan, quality }: Pick<ReviewProps, 'plan' | 'quality'>) {
    const t = useTranslations('Finance');
    if (!plan || !quality?.missed.length) return null;
    return <section className="finance-card" id="receipts">
        <div className="finance-line"><h2>{t('receipts')}</h2><span className="finance-note">{t('uncheckedCount', { count: pendingWeeks(quality).length })}</span></div>
        <div className="divide-y divide-line">{[...quality.missed].reverse().map(row => {
            const checked = !!quality.checked?.includes(row.date);
            return <div key={row.date} className="finance-line py-2">
                <b>{row.date} · {row.symbol}</b>
                <span className={checked ? 'text-faint' : 'text-warn'}>{checked ? t('noFill') : t('missing')}</span>
                <Receipt row={row} account={plan.id} source={plan.source} checked={checked} />
            </div>;
        })}</div>
    </section>;
}

function Returns({ periods, account, blocked }: Pick<ReviewProps, 'periods' | 'account' | 'blocked'>) {
    const t = useTranslations('Finance');
    const [year, select] = useState('');
    if (!periods?.length) return <div className="finance-card finance-line">
        <p>{periods ? t('emptyReview') : t('unavailable')}</p><FinanceLink href={records(account)}>{t('seeLedger')}</FinanceLink>
    </div>;
    const p = periods.find(row => row.key === year) ?? periods[0];
    const all = periods.find(row => row.key === 'all');
    const paused = blocked && p.to === all?.to;
    const profit = paused ? null : p.profit;
    const top = p.sources.find(row => profit && row.cents * profit > 0);
    const max = Math.max(1, Math.abs(p.sources[0]?.cents ?? 0));
    const sourceLink = (r: ReturnPeriod['sources'][number]) => {
        const href = records(account, r.symbol, p.from, p.to);
        return r.kind === 'income' ? href + '&kind=income' : r.kind === 'fees' ? href + '&kind=fees' :
            r.kind === 'adjustments' ? href + '&kind=other' : href;
    };
    const name = (r: ReturnPeriod['sources'][number]) => r.symbol || t(r.kind);
    const reason = paused ? t('verifyFirst') : profit === null ? t('noPrice') :
        top ? t(profit > 0 ? 'gain' : 'loss', { name: name(top), amount: dollars(top.cents, true) }) : t('flat');
    return <section className="finance-card return-hero">
        <div className="return-main">
            <div className="finance-line">
                <h2>{t('profit')} {p.to === all?.to && <span className="finance-note">· {t('estimate')}</span>}</h2>
                <div role="group" aria-label={t('period')} className="finance-segment">
                    {periods.map(row => <button key={row.key} aria-pressed={p.key === row.key} onClick={() => select(row.key)}>
                        {row.key === 'all' ? t('lifetime') : row.key}</button>)}
                </div>
            </div>
            <p data-return-value className={`finance-figure ${color(profit)}`}>{profit === null ? paused ? t('unknown') : t('unpriced') : dollars(profit, true)}</p>
            <p className="text-[15px] font-medium">{reason}</p>
            <p className="finance-note mt-1">{p.from} — {p.to} · USD</p>
            {all && all !== p && p.to === all.to && !paused && all.profit !== null && p.profit !== all.profit &&
                <p className="finance-note">{t('compare', { value: dollars(all.profit, true) })}</p>}
            {!paused && <details className="finance-fold">
                <summary>{t('scope')}</summary>
                <p className="finance-note">{t('netReturn')}</p>
                <dl className="finance-facts">
                    {(['start', 'end', 'funding', 'income', 'reinvested', 'fees'] as const).map(key =>
                        <div key={key}><dt>{t(key === 'start' ? 'from' : key === 'end' ? 'to' : key)}</dt><dd>{dollars(p[key])}</dd></div>)}
                    <div><dt>XIRR</dt><dd>{p.xirr == null ? '—' : fixedText(p.xirr * 100) + '%'}</dd></div>
                </dl>
                {/* G6 D4: amounts first, denominator expanded — the caliber itself is unchanged */}
                {profit !== null && p.funding !== null && p.funding > 0 &&
                    <p className="finance-note" data-profit-denominator>{t('profitDenominator', {
                        funding: dollars(p.funding), pct: `${profit < 0 ? '−' : '+'}${Math.abs(profit / p.funding * 100).toFixed(2)}%`,
                    })}</p>}
                {p.xirr != null && <p className="finance-note" data-xirr-denominator>{t('xirrDenominator', {
                    days: Math.round((Date.parse(p.to) - Date.parse(p.from)) / 86_400_000), from: p.from, to: p.to,
                })}</p>}
                <p className="finance-note">{t('cashRule')}</p>
                {p.flow.map((flow, i) => <div className="finance-line py-1" key={i}><span>{flow.date}</span><b>{dollars(flow.cents, true)}</b></div>)}
                <FinanceLink href={records(account, undefined, p.from, p.to)}>{t('checkLedger')}</FinanceLink>
            </details>}
        </div>
        <div className="return-sources">
            <div className="finance-line"><h2>{t('sources')}</h2><TabLink name="annual">{t('annualDetails')}</TabLink></div>
            {profit !== null && p.sources.length ? p.sources.map(row => <FinanceLink
                key={row.kind + row.symbol} href={sourceLink(row)} className="return-driver">
                <span>{name(row)}</span>
                <span className="return-rail" aria-hidden><i className={color(row.cents)} style={{ width: (Math.abs(row.cents) / max * 50) + '%', [row.cents > 0 ? 'left' : 'right']: '50%' }} /></span>
                <b className={color(row.cents)}>{dollars(row.cents, true)}</b>
            </FinanceLink>) : <p className="finance-note mt-4">{reason}</p>}
        </div>
    </section>;
}

export default function ReviewOverview(props: ReviewProps) {
    const { plan, cycles, quality, blocked, reviewDate, account, valuation } = props;
    const t = useTranslations('Finance');
    const pending = pendingWeeks(quality);
    const last = pending.at(-1);
    const total = quality?.total;
    const excluded = new Set(pending.map(m => quality?.cycleOf[m.date]));
    const valid = quality && cycles ? cycles.rows.filter(r => r.onPlan && r.status === 'done' && r.timingUsd !== null &&
        r.splitVsLumpUsd !== null && !excluded.has(r.key)) : [];
    const wait = cycles?.idleTotals.waitDays;
    // C-06: per-cycle averages divide by distinct funding cycles, not symbol rows
    const validCycles = new Set(valid.map(r => r.key)).size;
    const avg = (k: 'splitVsLumpUsd' | 'timingUsd') => validCycles ? dollars(Math.round(100 * valid.reduce((s, r) => s + r[k]!, 0) / validCycles), true) : '—';
    const missingDates = new Set(quality?.missed.map(item => item.date));
    const filled = total ? total.planned - total.missed : 0;
    const timing = valid.reduce((s, r) => s + r.timingUsd!, 0);
    // G6 D4: the wait average's numerator and denominator, from the finished cycles it averages over
    const waitRows = (cycles?.idle ?? []).filter((r) => r.status === 'done' && r.waitDays !== null && r.waitAmountCents > 0);
    const waitAmount = waitRows.reduce((s, r) => s + r.waitAmountCents, 0);
    const waitNumerator = waitRows.reduce((s, r) => s + r.waitDays! * r.waitAmountCents, 0) / 100;
    return <>
        {blocked ? <div className="finance-notice"><AlertCircle /><div><strong>{t('verifyFirst')}</strong><p className="finance-note">{t('verifyHelp')}</p></div>
            <FinanceLink href={'/ledger?tab=reconcile' + (account ? '&account=' + encodeURIComponent(account) : '')}>{t('reconcile')}</FinanceLink></div> :
            last && plan && <div className="finance-notice"><ClipboardCheck /><div><strong>{t('unchecked', { count: pending.length })}</strong>
                <p className="finance-note">{t('pendingText', { date: last.date, symbol: last.symbol })}</p></div><Receipt row={last} account={plan.id} source={plan.source} checked={false} /></div>}
        <ValuationNote valuation={valuation} />
        <Returns {...props} />
        {plan ? <div className="finance-duo">
            <section className="finance-card">
                <div className="finance-line"><h2>{t('execution')}</h2><TabLink name="cycles">{t('perTrade')}</TabLink></div>
                {total && total.planned && quality ? <>
                    <b className="text-[17px]">{t('planned', { filled, total: total.planned })}</b>
                    <div className="execution-track" aria-hidden>{quality.plannedDates?.map(date =>
                        <i key={date} className={missingDates.has(date) ? quality.checked?.includes(date) ? 'verified' : 'missing' : ''} />)}</div>
                    <dl className="finance-facts">
                        <div><dt>{t('unknown')}</dt><dd>{pending.length}</dd></div>
                        <div><dt>{t('noFill')}</dt><dd>{total.missed - pending.length}</dd></div>
                        <div><dt>{t('saving')}</dt><dd>{quality.rows.some(r => r.savingsCents !== null) ? dollars(total.savingsCents, true) : '—'}</dd></div>
                        <div><dt>{t('checkCost')}</dt><dd>{blocked || unresolvedCost(quality) ? t('unknown') : total.counted ? dollars(total.netCents, true) : '—'}</dd></div>
                    </dl>
                    <p className="finance-note">{t('savingCoverage', {
                        n: quality.rows.filter((r) => r.savingsCents !== null).length, counted: total.counted,
                    })}</p>
                    <p className="finance-note">{t('excluded')}</p>
                </> : <p className="finance-note">{quality ? t('noData') : t('unavailable')}</p>}
            </section>
            <section className="finance-card">
                <div className="finance-line"><h2>{t('decision')}</h2><TabLink name="rules">{t('tests')}</TabLink></div>
                <strong className="text-[17px]">{blocked ? t('verifyFirst') : !cycles || !quality ? t('unavailable') : valid.length ? t('compared', { n: valid.length }) : t('notReady')}</strong>
                {!blocked && valid.length > 0 && <p className="mt-2 text-sm">
                    {t(Math.round(timing * 100) === 0 ? 'costSame' : timing < 0 ? 'costBetter' : 'costWorse',
                        { amount: dollars(Math.abs(Math.round(timing * 100))) })}
                </p>}
                {reviewDate && <p className="finance-note mt-1">{reviewDate} · {t('performance')}</p>}
                {!blocked && <dl className="finance-facts mt-3">
                    <div><dt>{t('timing')}</dt><dd>{avg('timingUsd')}</dd></div>
                    <div><dt>{t('split')}</dt><dd>{avg('splitVsLumpUsd')}</dd></div>
                    <div><dt>{t('wait')}</dt><dd>{wait == null ? '—' : t('days', { n: fixedText(wait, 1) })}</dd></div>
                </dl>}
                {wait != null && waitAmount > 0 && <p className="finance-note" data-wait-denominator>{t('waitDenominator', {
                    amount: dollars(waitAmount), numerator: Math.round(waitNumerator).toLocaleString('en-US'),
                })}</p>}
                <p className="finance-note">{t('evidence')}</p>
            </section>
        </div> : <section className="finance-card"><div className="finance-line"><h2>{t('trades')}</h2><TabLink name="cycles">{t('perTrade')}</TabLink></div>
            <dl className="finance-kpis">
                <div><dt>{t('trades')}</dt><dd>{quality?.rows.length ?? '—'}</dd></div>
                <div><dt>{t('tracked')}</dt><dd>{quality?.rows.filter(row => row.vsOpenPct != null).length ?? '—'}</dd></div>
            </dl><p className="finance-note">{t('independent')}</p></section>}
    </>;
}
