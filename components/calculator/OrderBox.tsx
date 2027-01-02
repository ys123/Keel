'use client';

import { useTranslations } from 'next-intl';
import CopyField from '@/components/calculator/CopyField';
import { legPercent, type LegInfo, type Order, type OrderFail } from '@/lib/order-calc';
import type { CardGate } from '@/lib/order-guard';
import { cn } from '@/lib/utils';

const usd = (c: number) => `${c < 0 ? '-' : ''}$${(Math.abs(c) / 100).toFixed(2)}`;

/**
 * One order as the card shows it (B4/B5 gate rendering). When the gate blocks (unknown cash, unverified
 * corporate action, cash short) the numbers stay readable but there are no copy buttons — only the
 * "暂不提供复制" label; clearing the gate restores the tap-to-copy fields.
 */
export default function OrderBox({ order: o, index: i, symbol: sym, priceCents: P, ladder, gate, actionable, amountCents }: {
    order: (Order | OrderFail) & Partial<LegInfo>;
    index: number;
    symbol: string;
    priceCents: number;
    ladder: boolean;
    gate: CardGate;
    actionable: boolean;
    amountCents: number;
}) {
    const t = useTranslations('Calculator');
    const f = useTranslations('Finance');
    const copy = actionable && !gate;
    if (!o.ok) return <div className="card p-4 text-[14px] text-down">{t('underOne', { symbol: sym, amount: usd(amountCents) })}</div>;
    const tif = ladder && o.leg !== 1 ? 'GTC' : 'Day';
    const qty = o.mode === 'amt' ? (o.amount / 100).toFixed(2) : o.mode === 'frac' ? (o.qh / 100).toFixed(2) : String(o.n);
    const pct = ((o.L / P - 1) * 100).toFixed(2);
    const field = (label: string, value: string, big = false) => copy
        ? <CopyField label={label} value={value} big={big} />
        : <div className="flex flex-col gap-0.5 rounded-md border border-line px-2.5 py-1.5"><span className="text-[11px] text-faint">{label}</span><span className={cn('num', big ? 'text-[18px]' : 'text-[15px]')}>{value}</span></div>;
    return (
        <div className={cn('card flex flex-col gap-2.5 p-3.5', !!gate && 'border-down/60')}>
            {i === 0 && gate?.kind === 'cash_short' && (
                <p className="text-[13px] font-semibold text-down" data-guard="cash_short">{t('cashShort', { reserved: usd(gate.reservedCents), cash: usd(gate.cashCents) })}</p>
            )}
            <div className="flex items-center justify-between text-[13px]">
                <b>{ladder ? (o.merged?.length ? t('legMerged', { leg: o.leg ?? 1, pct: legPercent({ leg: o.leg ?? 1, merged: o.merged }), from: o.merged.join(t('legJoin')) }) : t('leg', { leg: o.leg ?? 1, pct: legPercent({ leg: o.leg ?? 1 }) })) : copy ? t('tapToCopy') : gate ? t('noCopy') : f('preview')}</b>
                <span className="num text-faint">{t('reserve', { amount: usd(o.reserved) })}</span>
            </div>
            <div className="grid grid-cols-[1fr_1fr_1.2fr] gap-2">
                {field('Symbol', sym)}
                {field(o.mode === 'amt' ? 'Amount $' : 'Quantity', qty)}
                {field('Limit $', (o.L / 100).toFixed(2), true)}
            </div>
            <p className="flex flex-wrap gap-1.5 text-[12px] text-faint">
                {['Buy', o.mode === 'amt' ? 'Dollars' : 'Shares', 'Limit', tif, t('regularHours')].map((x) => <span key={x} className="pill">{x}</span>)}
                <span className="pill num">{Number(pct) >= 0 ? '+' : ''}{pct}%</span>
            </p>
            {o.mode === 'whole' && o.tight && <p className="text-[12px] text-faint">{t('tightened', { limit: (o.L / 100).toFixed(2), n: o.n })}</p>}
        </div>
    );
}
