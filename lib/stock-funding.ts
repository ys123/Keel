import { weekStart, type StockStatus } from '@/lib/stock-plan';
import { validReserve } from '@/lib/ledger/rollover';

export type StockFunding = {
    cash: number | null;
    reserve: number;
    required: number;
    available: number | null;
    blocked: 'unknown' | 'short' | null;
};

// One cash pool for all stock cards. Reserve earlier weeks before later ones.
// Within a week never use symbol order as an implicit priority.
export function fundStockOrders<T extends { status: StockStatus }>(cards: T[], cash: number | null, reserve: number) {
    const weeks = new Map<string, number>();
    for (const { status } of cards) {
        if (status.kind !== 'order') continue;
        const week = weekStart(status.buyDate);
        const amount = status.amountCents;
        if (!Number.isSafeInteger(amount) || amount <= 0) cash = null;
        weeks.set(week, (weeks.get(week) ?? 0) + amount);
    }
    const available = cash !== null && Number.isSafeInteger(cash) && validReserve(reserve)
        ? Math.max(0, cash - reserve) : null;
    const funding = new Map<string, StockFunding>();
    let required = 0;
    for (const week of [...weeks.keys()].sort()) {
        required += weeks.get(week)!;
        funding.set(week, { cash, reserve, required, available,
            blocked: available === null || !Number.isSafeInteger(required) ? 'unknown' : required > available ? 'short' : null });
    }
    return cards.map(card => ({ ...card, funding: card.status.kind === 'order' ? funding.get(weekStart(card.status.buyDate)) : undefined }));
}
