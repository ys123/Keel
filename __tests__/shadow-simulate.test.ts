import { describe, expect, it } from 'vitest';
import { edgeOf, lastTradingDayOfWeek, predictWeek, settleWeek, type SimBar } from '@/lib/shadow/simulate';
import { addDays, isTradingDay } from '@/lib/nyse-calendar';

// 30 quiet sessions at $50 before the buy week (no gaps: markup 0.3%), then the week as given
function series(week: [open: number, low: number, close: number][], start = '2027-01-04'): SimBar[] {
    const bars: SimBar[] = [];
    let d = addDays(start, -60);
    while (d < start) { if (isTradingDay(d)) bars.push({ date: d, open: 50, low: 50, close: 50 }); d = addDays(d, 1); }
    let w = start;
    for (const [open, low, close] of week) {
        while (!isTradingDay(w)) w = addDays(w, 1);
        bars.push({ date: w, open, low, close });
        w = addDays(w, 1);
    }
    return bars.slice(-30 - week.length);
}

describe('shadow week replay', () => {
    it('predicts from the previous close only', () => {
        const p = predictWeek(series([[50, 49, 50]]), '2027-01-04')!;
        expect(p.predictedLimit).toBe(5015); // 50 × 1.003
        expect(p.predictedLadder.map((l) => l.limitCents)).toEqual([5015, 4950, 4900]);
    });

    it('fills the low legs on a dip and settles after the week', () => {
        // Mon opens at 50 (rule fills at 5000), Tue dips to 48.9 (legs 2 and 3 fill at their limits)
        const bars = series([[50, 49.8, 50], [49.8, 48.9, 49.5], [49.5, 49.4, 49.6], [49.6, 49.5, 49.7], [49.7, 49.6, 49.8]]);
        expect(lastTradingDayOfWeek('2027-01-04')).toBe('2027-01-08');
        const f = settleWeek(bars, '2027-01-04')!;
        expect(f.ruleFill).toBe(5000);
        const avg = 1 / (0.5 / 5000 + 0.3 / 4950 + 0.2 / 4900);
        expect(f.shadowFill).toBe(Math.round(avg));
        expect(edgeOf(f)).toBeGreaterThan(0);
        expect(settleWeek(bars.slice(0, -1), '2027-01-04')).toBeNull(); // Friday not in yet
    });

    it('sweeps unfilled legs on the last day, which costs more when prices rose', () => {
        const bars = series([[50, 50, 50.5], [50.5, 50.4, 51], [51, 50.9, 51.5], [51.5, 51.4, 52], [52.1, 52, 52.2]]);
        const f = settleWeek(bars, '2027-01-04')!;
        expect(f.ruleFill).toBe(5000);
        // legs 2 and 3 bought Friday at the open 52.10, under Thursday's close × 1.005
        expect(f.shadowFill).toBe(Math.round(1 / (0.5 / 5000 + 0.5 / 5210)));
        expect(edgeOf(f)).toBeLessThan(0);
    });

    it('predicts ahead of the buy date once the session before it has closed, never from the buy date itself', () => {
        const bars: SimBar[] = [];
        for (let d = '2026-11-02'; d <= '2026-12-31'; d = addDays(d, 1)) if (isTradingDay(d)) bars.push({ date: d, open: 50, low: 50, close: 50 });
        // up to Thursday 2026-12-31; Friday Jan 1 is a holiday, so that close is the last one before Monday's open
        expect(predictWeek(bars, '2027-01-04')?.predictedLimit).toBe(5015);
        expect(predictWeek(bars.slice(0, -1), '2027-01-04')).toBeNull(); // Thursday's close is not in yet
        const onlyBuyDay = series([[50, 49, 50]]).slice(-1);
        expect(predictWeek(onlyBuyDay, '2027-01-04')).toBeNull(); // no close before the buy date
    });
});
