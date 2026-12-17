import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import type { IndPoint } from '@/lib/chart/indicators';
import type { Basis } from '@/lib/chart/spec';
import { valuesOf } from '@/lib/chart/indicators';

// R75: monthly seasonality. Each calendar month's return = the month's last close ÷ the previous month's last close
// − 1, on the line shown (price, before-tax or after-tax total return). Only whole months: the last month in the data
// counts only once no trading day is left in it. The first month in the data is the base, not a sample.

export const MIN_SEASON_YEARS = 5;
export const MIN_SEASON_SAMPLES = MIN_SEASON_YEARS * 12;

export type MonthStat = { month: number; mean: number; median: number; up: number; n: number };
export type Seasonality = { from: string; to: string; samples: number; months: MonthStat[] };
export type SeasonalityResult = { ok: true; data: Seasonality } | { ok: false; reason: 'short'; years: number };

/** Whether a month (YYYY-MM) has no trading day after `date`. */
export function monthDone(date: string): boolean {
    const ym = date.slice(0, 7);
    for (let d = addDays(date, 1); d.slice(0, 7) === ym; d = addDays(d, 1)) if (isTradingDay(d)) return false;
    return true;
}

/** Each whole month's return, oldest first. */
export function monthlyReturns(points: readonly IndPoint[], basis: Basis): { month: string; ret: number }[] {
    const v = valuesOf(points, basis);
    const ends: { month: string; date: string; value: number }[] = [];
    points.forEach((p, i) => {
        const m = p.date.slice(0, 7);
        if (!(v[i] > 0)) return;
        if (ends.length && ends[ends.length - 1].month === m) ends[ends.length - 1] = { month: m, date: p.date, value: v[i] };
        else ends.push({ month: m, date: p.date, value: v[i] });
    });
    if (ends.length && !monthDone(ends[ends.length - 1].date)) ends.pop();
    const out: { month: string; ret: number }[] = [];
    for (let i = 1; i < ends.length; i++) out.push({ month: ends[i].month, ret: ends[i].value / ends[i - 1].value - 1 });
    return out;
}

const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    const k = s.length >> 1;
    return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};

/** Mean, median and up-years per calendar month; fewer than five years of whole months shows a reason instead. */
export function seasonality(points: readonly IndPoint[], basis: Basis): SeasonalityResult {
    const rets = monthlyReturns(points, basis);
    if (rets.length < MIN_SEASON_SAMPLES) return { ok: false, reason: 'short', years: Math.floor((rets.length / 12) * 10) / 10 };
    const by: number[][] = Array.from({ length: 12 }, () => []);
    for (const r of rets) by[Number(r.month.slice(5, 7)) - 1].push(r.ret);
    const months = by.map((xs, i) => ({
        month: i + 1, n: xs.length, up: xs.filter((x) => x > 0).length,
        mean: xs.reduce((a, b) => a + b, 0) / xs.length, median: median(xs),
    }));
    // The span shown: the base month (the one before the first sample) to the last whole month
    const first = rets[0].month;
    const [y, m] = first.split('-').map(Number);
    const base = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    return { ok: true, data: { from: base, to: rets[rets.length - 1].month, samples: rets.length, months } };
}
