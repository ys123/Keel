import { capOf, DEFAULT_MARKUP, ladderFor, orderFor } from '@/lib/order-calc';
import type { BoundaryChoices } from '@/lib/boundary';
import type { Cycle, FundingSchedule } from '@/lib/nyse-calendar';
import type { PolicySettings } from '@/lib/policy';
import { sanitizeOrderSettings, type OrderSettings } from '@/lib/order-settings';
import type { Reference } from '@/lib/market/reference';
import { parseCents } from '@/lib/ledger/money';
import { orderBudget } from '@/lib/order-budget';
import { cardGate } from '@/lib/order-guard';
import type { OrderGuide } from '@/lib/actions/order-settings.actions';

// Same policy and allocation rules as /plan. Return only a count to the presentation layer.
export function countEtf(cycle: Cycle | null, settings: OrderSettings | null, policy: PolicySettings,
    funding: FundingSchedule, choices: BoundaryChoices, symbol: string, ref: Reference | null, guide?: OrderGuide) {
    if (!cycle || !settings || guide?.failed || guide?.noPortfolio) return 0;
    settings = sanitizeOrderSettings(settings);
    const manual = settings.manualDate && settings.manualDate !== cycle.next ? null : parseCents(settings.manual[symbol]);
    if (manual && ref && Math.abs(manual / ref.closeCents - 1) > .1) return 0;
    const price = manual || (ref && !ref.freshness.stale ? ref.closeCents : 0);
    if (!price) return 0;
    const mk = ref?.markup ?? DEFAULT_MARKUP;
    const { amount, reservedOrders } = orderBudget({
        cycle, cap: capOf(price, mk), closed: new Set(settings.closed), funding, choices, ledger: guide,
        monthly: key => parseCents(settings.month[key]) ?? 0,
        override: date => settings.over[date] ? parseCents(settings.over[date]) ?? 0 : null,
        ladder: policy.orderType === 'ladder',
    });
    if (!amount) return 0;
    const orders = policy.orderType === 'ladder' ? ladderFor(amount, price, policy.shares, mk).legs : [orderFor(amount, price, policy.shares, mk)];
    const reservedCents = orders.reduce((s, o) => s + (o.ok ? o.reserved : 0), 0);
    // A recorded manual attestation for this buy date clears the corporate-action gate here exactly as on
    // /plan (L6-14): the overview must not say 0 orders while the plan page can copy.
    const attested = !!guide?.tickets?.some((t) => t.date === cycle.next && t.symbol === symbol && t.actionAttested?.source);
    if (guide && cardGate({ ...guide, reservedCents, cashCents: guide.cashCents == null ? null : guide.cashCents - reservedOrders,
        actionUnknown: !!ref?.adjustmentUnknown && !attested })) return 0;
    return orders.filter(o => o.ok).length;
}
