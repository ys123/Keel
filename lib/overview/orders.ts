import { capOf, DEFAULT_MARKUP, ladderFor, monthlyPlan, orderFor } from '@/lib/order-calc';
import { withMerges, type BoundaryChoices } from '@/lib/boundary';
import type { Cycle, FundingSchedule } from '@/lib/nyse-calendar';
import type { PolicySettings } from '@/lib/policy';
import type { OrderSettings } from '@/lib/order-settings';
import type { Reference } from '@/lib/market/reference';
import { parseCents } from '@/lib/ledger/money';

// Same policy and allocation rules as /plan. Return only a count to the presentation layer.
export function countEtf(cycle: Cycle | null, settings: OrderSettings | null, policy: PolicySettings,
    funding: FundingSchedule, choices: BoundaryChoices, symbol: string, ref: Reference | null) {
    if (!cycle || !settings) return 0;
    const manual = parseCents(settings.manual[symbol]);
    if (manual && ref && Math.abs(manual / ref.closeCents - 1) > .1) return 0;
    const price = manual || (ref && !ref.freshness.stale ? ref.closeCents : 0);
    if (!price) return 0;
    const mk = ref?.markup ?? DEFAULT_MARKUP;
    const plan = withMerges((key, dates) => monthlyPlan(parseCents(settings.month[key]) ?? 0, dates, capOf(price, mk)),
        new Set(settings.closed), funding, choices)(cycle.key, cycle.dates);
    const amount = parseCents(settings.over[cycle.next]) ?? plan[cycle.next]?.amount;
    if (!amount) return 0;
    const orders = policy.orderType === 'ladder' ? ladderFor(amount, price, policy.shares, mk).legs : [orderFor(amount, price, policy.shares, mk)];
    return orders.filter(o => o.ok).length;
}
