'use client';

import { useState, useTransition } from 'react';
import { toast } from '@/lib/toast';
import { useTranslations } from 'next-intl';
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { FinanceLink } from '@/components/finance/Workspace';
import { brokerImportHref } from '@/lib/profile-tabs';
import { formatCents } from '@/lib/ledger/money';
import { reconcileOrderLeg, type OrderGuide } from '@/lib/actions/order-settings.actions';
import { eligibleFill, legBalance, ticketStatus, type Disposition, type Ticket } from '@/lib/order-ticket';

type Props = { guide: OrderGuide; refresh: () => void };

/** C-20: distinct broker order numbers among the selected fills. More than
 * one means the user is merging fills across broker orders and must check
 * the cancel/replace or split history first. The system never pre-checks. */
export function selectedBrokerOrderIds(fills: string[], executions: { id: string; brokerOrderId?: string }[]): string[] {
    return [...new Set(executions.filter(e => fills.includes(e.id) && e.brokerOrderId).map(e => e.brokerOrderId!))];
}

function TicketCard({ ticket, guide, refresh }: Props & { ticket: Ticket }) {
    const t = useTranslations('Finance');
    const [index, setIndex] = useState(-1);
    const [checked, setChecked] = useState(false);
    const [state, setState] = useState<Disposition>('open');
    const [fills, setFills] = useState<string[]>([]);
    const [busy, start] = useTransition();
    const executions = guide.executions ?? [];
    const ledger = '/ledger?' + new URLSearchParams({ tab: 'records', account: guide.account ?? '', symbol: ticket.symbol, exact: '1', from: ticket.date });
    const leg = ticket.legs[index];
    const balance = leg && legBalance(ticket, { ...leg, state, fills }, executions);
    const total = ticket.legs.reduce((s, l) => s + l.reserved, 0);
    // G6 C1: posting ≠ linking ≠ reconciling. A fill already in the ledger reads "posted, awaiting link"
    // (never "awaiting receipt"), and importing it does not release the reservation — only linking does.
    const claimed = new Set((guide.tickets ?? []).filter((o) => o !== ticket).flatMap((o) => o.legs.flatMap((l) => l.fills)));
    const stateOf = ticketStatus(ticket, executions, claimed);
    const held = stateOf.held;
    const paid = stateOf.paid;
    const statusText = stateOf.status === 'finished' ? t('finished')
        : stateOf.status === 'posted_unlinked' ? t('postedUnlinked')
        : stateOf.status === 'partial' ? t('partial')
        : stateOf.status === 'invalid' ? t('unknown')
        : t('openOrder');
    const nextLeg = ticket.legs.findIndex((l) => l.state === 'open' && !legBalance(ticket, l, executions).filled &&
        stateOf.candidates.some((e) => eligibleFill(ticket, l, e)));
    const candidates = leg ? executions.filter(e => eligibleFill(ticket, leg, e) && !guide.tickets?.some(other =>
        other.legs.some(l => l !== leg && l.fills.includes(e.id)))) : [];
    const open = (i: number) => {
        setIndex(i);
        setState(ticket.legs[i].state);
        setChecked(false);
        setFills(ticket.legs[i].fills.filter(id => executions.some(e => e.id === id && eligibleFill(ticket, ticket.legs[i], e))));
    };
    const save = () => start(async () => {
        if (guide.version == null || !guide.account || !checked || !leg || balance.invalid) return;
        const ok = await reconcileOrderLeg({ account: guide.account, date: ticket.date, version: guide.version, index, state, fills }).catch(() => false);
        if (ok) toast.success(t('saved'));
        else toast.error(t('error'));
        setIndex(-1);
        refresh();
    });
    return <article className="finance-card" data-ticket={ticket.date} id={'order-' + ticket.date}>
        <div className="finance-line">
            <h2>{ticket.symbol} · {ticket.date}</h2>
            <b className={held ? 'text-warn' : 'text-up'} data-ticket-status={stateOf.status}>{statusText}</b>
        </div>
        <dl className="finance-kpis">
            <div><dt>{t('pinned')}</dt><dd>{formatCents(total)}</dd></div>
            <div><dt>{t('actual')}</dt><dd>{formatCents(paid)}</dd></div>
            <div><dt>{t('stillHeld')}</dt><dd>{formatCents(held)}</dd></div>
        </dl>
        {stateOf.candidates.length > 0 && nextLeg >= 0 && (
            <p className="mt-3">
                <button type="button" className="btn btn-primary" onClick={() => open(nextLeg)}>
                    {t('nextLink', { amount: formatCents(stateOf.candidateCents) })}
                </button>
            </p>
        )}
        <div className="my-4 divide-y divide-line">{ticket.legs.map((l, i) => {
            const result = legBalance(ticket, l, executions);
            const legPosted = l.state === 'open' && !result.filled && stateOf.candidates.some((e) => eligibleFill(ticket, l, e));
            return <div key={i} className="finance-line py-2">
                <span>{t('leg', { n: i + 1 })} · {l.hundredths === null ? formatCents(l.reserved) : l.hundredths / 100 + ' × ' + formatCents(l.limit)} · {l.duration}</span>
                <b>{result.invalid ? t('unknown') : result.filled ? t('posted') : legPosted ? t('postedUnlinked') : t(l.state)}</b>
                <button className="finance-link" onClick={() => open(i)}>{t('orderCheck')}</button>
            </div>;
        })}</div>
        <div className="finance-line"><p className="finance-note">{t('heldHelp')}</p><FinanceLink href={ledger}>{t('checkLedger')}</FinanceLink></div>
        <Dialog open={!!leg} onOpenChange={v => { if (!v && !busy) setIndex(-1); }}>
            {leg && <DialogContent className="max-h-[90dvh] overflow-y-auto">
                <DialogTitle>{ticket.symbol} · {t('leg', { n: index + 1 })} · {leg.duration} · {formatCents(leg.limit)}</DialogTitle>
                <DialogDescription>{t('legHelp')}</DialogDescription>
                <fieldset className="space-y-2">
                    <legend className="text-sm font-semibold">{t('linkFills')}</legend>
                    {!candidates.length && <p className="finance-note">{t('noEligible')}</p>}
                    {candidates.map(e => <label key={e.id} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={fills.includes(e.id)} onChange={event => {
                            setFills(event.target.checked ? [...fills, e.id] : fills.filter(id => id !== e.id));
                            setChecked(false);
                        }} />{e.date} · {e.qty} × ${e.price} · {formatCents(e.spent)} · {e.brokerOrderId ? t('brokerOrder', { id: e.brokerOrderId }) : t('noBrokerOrder') + ' · ' + e.id.slice(-6)}
                    </label>)}
                    {selectedBrokerOrderIds(fills, executions).length > 1 &&
                        <p className="text-down" role="alert">{t('crossBrokerOrder', { ids: selectedBrokerOrderIds(fills, executions).join(', ') })}</p>}
                    <FinanceLink href={brokerImportHref(guide.account, guide.source)}>{t('import')}</FinanceLink>
                </fieldset>
                <div className="finance-segment">{(['open', 'cancelled', 'expired'] as const).map(s =>
                    <button key={s} aria-pressed={s === state} onClick={() => { setState(s); setChecked(false); }}>{t(s)}</button>)}</div>
                <div className="finance-line"><b>{t('stillHeld')}</b><strong>{formatCents(balance.held)}</strong></div>
                {balance.invalid && <p className="text-down" role="alert">{t('invalidLinks')}</p>}
                <label className="flex gap-2 text-sm"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />{t('verifyOrder')}</label>
                <DialogFooter>
                    <button className="btn" disabled={busy} onClick={() => setIndex(-1)}>{t('cancel')}</button>
                    <button className="btn btn-primary" disabled={busy || !checked || balance.invalid} onClick={save}>{t('apply')}</button>
                </DialogFooter>
            </DialogContent>}
        </Dialog>
    </article>;
}

export default function OrderTickets({ guide, refresh }: Props) {
    const t = useTranslations('Finance');
    const tickets = [...guide.tickets ?? []].sort((a, b) => b.date.localeCompare(a.date));
    const active = tickets.filter(ticket => ticket.date === guide.buyDate || !!guide.reservations?.[ticket.date]);
    const history = tickets.filter(ticket => !active.includes(ticket));
    const show = (ticket: Ticket) => <TicketCard key={ticket.date} ticket={ticket} guide={guide} refresh={refresh} />;
    return <>{active.map(show)}{!!history.length && <details className="finance-card">
        <summary className="cursor-pointer font-semibold">{t('pastOrders')} · {history.length}</summary>
        <div className="finance-stack mt-3">{history.map(show)}</div>
    </details>}</>;
}
