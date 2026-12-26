'use client';

import Link from 'next/link';
import { useLocale, useTimeZone, useTranslations } from 'next-intl';
import CopyField from '@/components/calculator/CopyField';
import OrderNotes, { type NoteLine } from '@/components/calculator/OrderNotes';
import type { StockOrderCard } from '@/lib/actions/stock-plan.actions';
import { orderFor } from '@/lib/order-calc';
import { safeUrl } from '@/lib/calendar/month';
import { displayDay, timeZoneLabel } from '@/lib/display-time';
import { marketOpenAt } from '@/lib/order-settings';
import InfoTip, { TipText } from '@/components/ui/info-tip';

const usd = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// R26: the stock group of "this week's order", under the ETF card. One card per stock. No plan or no reason card:
// no order, only what to fill in first. No view on any stock: the card only carries out the user's own plan.
export default function StockOrders({ cards }: { cards: StockOrderCard[] }) {
    const t = useTranslations('StockOrders');
    const locale = useLocale();
    const fmt = (s: string) => {
        const [y, m, d] = s.split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    };
    if (!cards.length) return null;
    return (
        <section className="flex flex-col gap-2.5" aria-label={t('title')}>
            <div className="section-head">
                <div className="min-w-0">
                    <h2 className="section-title flex items-center gap-1">{t('title')}<InfoTip label={t('title')} guide="stock-rules"><TipText>{t('sub')}</TipText><TipText>{t('info')}</TipText></InfoTip></h2>
                </div>
            </div>
            {cards.map((c) => <StockCardView key={c.symbol} card={c} fmt={fmt} />)}
        </section>
    );
}

function StockCardView({ card, fmt }: { card: StockOrderCard; fmt: (s: string) => string }) {
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const t = useTranslations('StockOrders');
    const s = card.status;
    const head = (
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
            <Link href={`/stocks/${card.symbol}#my-plan`} className="mono font-bold">{card.symbol}</Link>
            {card.plan && <span className="num text-faint">{t('planLine', { budget: usd(card.plan.lossBudgetCents), cap: usd(card.plan.lossBudgetCents * 2), buys: card.plan.totalBuys })}</span>}
        </div>
    );
    const pending = card.pending.length > 0 && (
        <p className="text-[12px] text-faint">{t('pending', { version: card.pending[0].version, date: fmt(displayDay(card.pending[0].effectiveAt, timeZone)) })}</p>
    );

    if (s.kind === 'needsSetup') {
        return (
            <div className="card flex flex-col gap-1.5 p-3.5 text-[13px]" data-status="needsSetup">
                {head}
                <p>{t('needsSetup')}</p>
                <p className="text-faint">{s.missing.map((m) => t(`missing.${m}`)).join(' · ')}</p>
                {pending}
                <Link href={`/stocks/${card.symbol}#my-plan`} className="btn btn-ghost h-8 self-start">{t('openPlan')}</Link>
            </div>
        );
    }
    if (s.kind === 'done' || s.kind === 'capReached') {
        return (
            <div className="card flex flex-col gap-1.5 p-3.5 text-[13px]" data-status={s.kind}>
                {head}
                <p className="text-faint">{s.kind === 'done' ? t('done', { count: s.count }) : t('capReached', { cap: usd(s.capCents), invested: usd(s.investedCents) })}</p>
                {pending}
            </div>
        );
    }
    if (s.kind === 'eventWeek') {
        return (
            <div className="card flex flex-col gap-1.5 p-3.5 text-[13px]" data-status="eventWeek">
                {head}
                <p>{t('eventWeek', { week: fmt(s.week) })}</p>
                <ul className="flex flex-col gap-1 text-faint">
                    {s.events.map((e) => {
                        const url = safeUrl(e.url);
                        return (
                            <li key={`${e.type}-${e.date}`}>
                                {t(`events.${e.type as 'lockup_expiry' | 'index_add' | 'index_remove'}`)} · {fmt(e.date)} · <q dir="auto">{e.quote}</q>
                                {url && <> · <a href={url} target="_blank" rel="noopener noreferrer" className="underline">{t('source')}</a></>}
                            </li>
                        );
                    })}
                </ul>
                <p className="text-faint">{s.next ? t('nextAfterEvent', { date: fmt(s.next.buyDate), index: s.next.index, count: s.next.count }) : t('noNextAfterEvent')}</p>
                {pending}
            </div>
        );
    }

    // An order: Amount (IBKR buys fractions by amount) and Limit = last close × (1 + markup), from lib/order-calc.ts
    const ref = card.reference;
    const stale = !ref || ref.freshness.stale;
    const funding = card.funding;
    const funded = funding?.blocked === null;
    const o = funded && !stale ? orderFor(s.amountCents, ref.closeCents, 'amt', ref.markup) : null;
    const whole = o?.ok ? Math.floor(s.amountCents / o.L) : 0;
    const localOpen = marketOpenAt(s.buyDate, timeZone);
    const notes: NoteLine[] = [
        ref ? { key: 'limit', text: ref.newListing ? t('limitNew', { close: usd(ref.closeCents), date: fmt(ref.date) }) : t('limitRule', { close: usd(ref.closeCents), date: fmt(ref.date), pct: (ref.markup * 100).toFixed(1), gaps: ref.gaps ?? 0, window: ref.window ?? 0 }) } : null,
        o?.ok ? { key: 'whole', text: whole >= 1 ? t('wholeShares', { n: whole, limit: (o.L / 100).toFixed(2) }) : t('noWholeShare') } : null,
        { key: 'room', text: t('room', { invested: usd(s.investedCents), cap: usd(s.capCents) }) },
        card.rates && card.rates.touch21 !== null && card.rates.medianMae21 !== null
            ? { key: 'baseRates', text: t('baseRates', { symbol: card.symbol, touch21: `${(card.rates.touch21 * 100).toFixed(0)}%`, mae21: `${(card.rates.medianMae21 * 100).toFixed(1)}%` }) }
            : null,
    ].filter((x): x is NoteLine => x !== null);
    return (
        <div className="flex flex-col gap-2.5" data-status="order">
            <div className="card flex flex-col gap-2.5 p-3.5">
                {head}
                <p className="text-[12px] text-faint">{t('when', { date: fmt(localOpen.date), index: s.index, count: s.count, time: localOpen.time, zone: timeZoneLabel(locale, timeZone) })}</p>
                {!funded ? (
                    <p className="text-[13px] text-down" data-stock-guard={funding?.blocked ?? 'unknown'} role="alert">
                        {funding?.blocked === 'short' && funding.available !== null
                            ? t('short', { required: usd(funding.required), available: usd(funding.available), gap: usd(funding.required - funding.available) })
                            : t('unknownCash')}
                        {' '}<Link href="/ledger" className="underline">{t('checkCash')}</Link>
                    </p>
                ) : stale ? (
                    <p className="text-[13px] text-down">{t('stale')}</p>
                ) : o?.ok ? (
                    <div className="grid grid-cols-[1fr_1fr_1.2fr] gap-2">
                        <CopyField label="Symbol" value={card.symbol} />
                        <CopyField label="Amount $" value={(s.amountCents / 100).toFixed(2)} />
                        <CopyField label="Limit $" value={(o.L / 100).toFixed(2)} big />
                    </div>
                ) : null}
                {funded && funding?.available != null && <p className="text-xs text-faint" data-stock-cash>
                    {t('funding', { available: usd(funding.available), reserve: usd(funding.reserve), required: usd(funding.required) })}
                </p>}
                {pending}
            </div>
            <OrderNotes lines={notes} label={t('notesTitle')} />
        </div>
    );
}
