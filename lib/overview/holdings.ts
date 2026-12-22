import 'server-only';
import { readWatchData } from '@/lib/chart/store';
import { isFund } from '@/lib/market/is-fund';
import type { ValueEntry } from '@/lib/ledger/value';
import type { Allocation } from '@/lib/policy';
import type { DailyBar } from '@/lib/market/daily-bars';
import { curve, type Holding } from './holding';

export async function holdingCards(userId: string, entries: ValueEntry[], values: Map<string, number | null>,
    allocation: Allocation[], bars: Record<string, DailyBar[]>, withholding: number): Promise<Holding[]> {
    const total = [...values.values()].reduce<number>((a, v) => v === null ? NaN : a + v, 0);
    const cards = await Promise.all([...values].map(async ([symbol, value]) => {
        const target = allocation.find(a => a.symbol === symbol)?.targetWeight ?? null;
        const fund = target !== null || await isFund(symbol).catch(() => false);
        const points = await readWatchData(userId, symbol, { bars: bars[symbol] ?? [], withholding });
        const first = entries.filter(e => e.symbol === symbol && (e.qty ?? 0) > 0 && e.kind === 'fill').map(e => e.effectiveDate).sort()[0];
        return {
            symbol, fund, target, weight: total > 0 && value !== null ? value / total : null,
            series: { held: curve(points, first, 'held'), '1y': curve(points, first, '1y'), '3y': curve(points, first, '3y') },
        };
    }));
    return cards.sort((a, b) => Number(b.fund) - Number(a.fund) || (values.get(b.symbol) ?? -1) - (values.get(a.symbol) ?? -1));
}
