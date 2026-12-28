import 'server-only';
import { readWatchData } from '@/lib/chart/store';
import { isFund } from '@/lib/market/is-fund';
import { distributionDay, isWithholding, type ValueEntry } from '@/lib/ledger/value';
import type { Allocation } from '@/lib/policy';
import type { DailyBar } from '@/lib/market/daily-bars';
import { keepByExDate, keptPayments, type WithholdingFlow } from '@/lib/review/withholding';
import { curve, type Holding } from './holding';

export async function holdingCards(userId: string, entries: ValueEntry[], values: Map<string, number | null>,
    allocation: Allocation[], bars: Record<string, DailyBar[]>, withholding: number): Promise<Holding[]> {
    const total = [...values.values()].reduce<number>((a, v) => v === null ? NaN : a + v, 0);
    const cards = await Promise.all([...values].map(async ([symbol, value]) => {
        const row = allocation.find(a => a.symbol === symbol);
        const target = row?.targetWeight ?? null;
        const fund = target !== null || await isFund(symbol).catch(() => false);
        const series = bars[symbol] ?? [];
        const flows: WithholdingFlow[] = entries.flatMap<WithholdingFlow>(e => e.kind !== 'cash_flow' || e.symbol !== symbol ? [] :
            e.type === 'distribution' ? [{ date: distributionDay(e), amountCents: e.amountCents, kind: 'distribution' as const }] :
            isWithholding(e.action) ? [{ date: distributionDay(e), amountCents: e.amountCents, kind: 'withholding' as const }] : []);
        const keep = keepByExDate(keptPayments(flows), series).keep;
        const points = await readWatchData(userId, symbol, { bars: series, withholding, keep });
        const first = entries.filter(e => e.symbol === symbol && (e.qty ?? 0) > 0 && e.kind === 'fill').map(e => e.effectiveDate).sort()[0];
        return {
            symbol, fund, target, basketWeight: row?.currentWeight ?? null, firstBuy: first, weight: total > 0 && value !== null ? value / total : null,
            series: { held: curve(points, first, 'held'), '1y': curve(points, first, '1y'), '3y': curve(points, first, '3y') },
        };
    }));
    return cards.sort((a, b) => Number(b.fund) - Number(a.fund) || (values.get(b.symbol) ?? -1) - (values.get(a.symbol) ?? -1));
}
