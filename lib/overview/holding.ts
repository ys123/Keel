import { rebase, type ChartPoint } from '@/lib/chart/series';
import { addDays } from '@/lib/nyse-calendar';

export const ranges = ['1y', '3y', 'held'] as const;
export type Period = typeof ranges[number];
export type Holding = {
    symbol: string; fund: boolean; weight: number | null; target: number | null; basketWeight?: number | null; firstBuy?: string;
    series: Record<Period, ReturnType<typeof curve>>;
};

export function curve(points: ChartPoint[], firstBuy: string, period: Period) {
    const last = points.at(-1);
    if (!last) return null;
    const from = period === 'held' ? firstBuy : addDays(last.date, period === '1y' ? -365 : -1096);
    const window = rebase(points, from);
    if (!window.length) return null;
    let peak = 0;
    const daily = window.map(({ trPost }) => {
        peak = Math.max(peak, trPost);
        return [trPost / window[0].trPost - 1, trPost / peak - 1] as const;
    });
    const worst = Math.min(...daily.map(p => p[1]));
    // Bound the SVG and RSC payload. Retain the deepest drawdown and both endpoints.
    const stride = Math.ceil(daily.length / 260);
    const trough = daily.findIndex(p => p[1] === worst);
    const line = daily.filter((_, i) => i % stride === 0 || i === daily.length - 1 || i === trough);
    return { worst, line, gain: daily.at(-1)![0], drawdown: daily.at(-1)![1] };
}

export function watchHref(symbol: string, period: Period) {
    return `/market?s=${encodeURIComponent(symbol)}&mode=single&range=${period}&iv=day&line=post`;
}
