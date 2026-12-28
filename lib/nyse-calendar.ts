// NYSE trading days and the weekly buy dates (requirements §3.4), by rule, with no API: the reference calculator's
// holidays(). Extra closures (rare: a national day of mourning, a storm) can be passed in by the caller.

const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const parts = (s: string) => s.split('-').map(Number) as [number, number, number];
const dowOf = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
export const dayOfWeek = (s: string) => dowOf(...parts(s));
export const addDays = (s: string, k: number) => {
    const [y, m, d] = parts(s);
    const t = new Date(Date.UTC(y, m - 1, d + k));
    return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
};
const nthDow = (y: number, m: number, wd: number, n: number) => ymd(y, m, 1 + ((wd - dowOf(y, m, 1) + 7) % 7) + (n - 1) * 7);
const lastDow = (y: number, m: number, wd: number) => {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return ymd(y, m, last - ((dowOf(y, m, last) - wd + 7) % 7));
};
function easter(y: number) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    return ymd(y, Math.floor((h + l - 7 * m + 114) / 31), ((h + l - 7 * m + 114) % 31) + 1);
}

export type Holiday = 'newYear' | 'mlk' | 'presidents' | 'goodFriday' | 'memorial' | 'juneteenth' | 'independence' | 'labor' | 'thanksgiving' | 'christmas';
const cache = new Map<number, Record<string, Holiday>>();

/** Full-day NYSE closures for a year, by the exchange's fixed rules. */
export function nyseHolidays(y: number): Record<string, Holiday> {
    const hit = cache.get(y);
    if (hit) return hit;
    const H: Record<string, Holiday> = {};
    const fixed = (m: number, d: number, name: Holiday, satToFri = true) => {
        const w = dowOf(y, m, d);
        let s = ymd(y, m, d);
        if (w === 6) { if (!satToFri) return; s = addDays(s, -1); } else if (w === 0) s = addDays(s, 1);
        H[s] = name;
    };
    fixed(1, 1, 'newYear', false); // a Saturday New Year's Day is not moved to Friday
    H[nthDow(y, 1, 1, 3)] = 'mlk';
    H[nthDow(y, 2, 1, 3)] = 'presidents';
    H[addDays(easter(y), -2)] = 'goodFriday';
    H[lastDow(y, 5, 1)] = 'memorial';
    if (y >= 2022) fixed(6, 19, 'juneteenth');
    fixed(7, 4, 'independence');
    H[nthDow(y, 9, 1, 1)] = 'labor';
    H[nthDow(y, 11, 4, 4)] = 'thanksgiving';
    fixed(12, 25, 'christmas');
    cache.set(y, H);
    return H;
}

export const holidayOn = (s: string): Holiday | null => nyseHolidays(Number(s.slice(0, 4)))[s] ?? null;

// Exceptional full-session US equity closures since 2000. Missing prices on
// any other session must still stop the shadow replay.
const exceptionalClosures = new Set([
    '2001-09-11', '2001-09-12', '2001-09-13', '2001-09-14',
    '2004-06-11', '2007-01-02', '2012-10-29', '2012-10-30',
    '2018-12-05', '2025-01-09',
]);

export function isTradingDay(s: string, extraClosed: ReadonlySet<string> = new Set()): boolean {
    const w = dayOfWeek(s);
    return w !== 0 && w !== 6 && !exceptionalClosures.has(s) && !holidayOn(s) && !extraClosed.has(s);
}

export const nextTradingDay = (s: string, extraClosed?: ReadonlySet<string>) => {
    while (!isTradingDay(s, extraClosed)) s = addDays(s, 1);
    return s;
};
const mondayOf = (s: string) => addDays(s, -((dayOfWeek(s) + 6) % 7));

export const FIRST_CYCLE = '2026-12'; // weekly buying starts with the December 2026 round

// Funding day (R9): income arrives on this day of every month; d1 is the first NYSE trading day strictly after it.
// A user setting, not a policy rule. A change applies from the next cycle on, so the schedule is a list of
// { from: 'YYYY-MM', day } changes; the day in force for a cycle is the newest change whose `from` is not later.
export const DEFAULT_FUNDING_DAY = 8;
export const MIN_FUNDING_DAY = 1;
export const MAX_FUNDING_DAY = 28;
export type FundingChange = { from: string; day: number };
export type FundingSchedule = readonly FundingChange[];

export const validFundingDay = (day: unknown): number | null =>
    Number.isInteger(day) && (day as number) >= MIN_FUNDING_DAY && (day as number) <= MAX_FUNDING_DAY ? (day as number) : null;

/** The funding day for the cycle `key` ('YYYY-MM'). */
export function fundingDayFor(key: string, funding: FundingSchedule = []): number {
    let day = DEFAULT_FUNDING_DAY;
    let from = '';
    for (const c of funding) if (c.from <= key && c.from >= from && validFundingDay(c.day)) { day = c.day; from = c.from; }
    return day;
}

const cycleKey = (y: number, m: number) => `${y}-${pad(m)}`;
// First trading day strictly after `day` of month y-m
const afterDay = (y: number, m: number, day: number, extraClosed?: ReadonlySet<string>) => nextTradingDay(addDays(ymd(y, m, day), 1), extraClosed);
// Where cycle y-m ends: the next month's d1 by this cycle's own funding day, so a later change never moves it
const endOf = (y: number, m: number, extraClosed?: ReadonlySet<string>, funding?: FundingSchedule) => {
    const [ny, nm] = shiftMonth(y, m, 1);
    return afterDay(ny, nm, fundingDayFor(cycleKey(y, m), funding), extraClosed);
};

/** Where cycle y-m ends: the next cycle's d1 (exclusive). With cycleStart, the cycle is [d1, next). */
export const cycleEnd = (y: number, m: number, extraClosed?: ReadonlySet<string>, funding?: FundingSchedule) => endOf(y, m, extraClosed, funding);

/** d1 of cycle y-m: the first trading day after its funding day, and never before the previous cycle's end. */
export function cycleStart(y: number, m: number, extraClosed?: ReadonlySet<string>, funding?: FundingSchedule): string {
    const own = afterDay(y, m, fundingDayFor(cycleKey(y, m), funding), extraClosed);
    const [py, pm] = shiftMonth(y, m, -1);
    const prevEnd = endOf(py, pm, extraClosed, funding);
    return own > prevEnd ? own : prevEnd;
}

/** One funding cycle (keyed by its month): d1 = first trading day after the funding day (default the 8th), then the
 *  first trading day of each following Monday–Friday week, while before this cycle's end. Empty before FIRST_CYCLE. */
export function buyDates(y: number, m: number, extraClosed?: ReadonlySet<string>, funding?: FundingSchedule): string[] {
    if (cycleKey(y, m) < FIRST_CYCLE) return [];
    const d1 = cycleStart(y, m, extraClosed, funding);
    const nd1 = endOf(y, m, extraClosed, funding);
    if (d1 >= nd1) return [];
    const list = [d1];
    for (let wk = addDays(mondayOf(d1), 7); wk < nd1; wk = addDays(wk, 7)) {
        let s = wk;
        let k = 0;
        while (k < 5 && !isTradingDay(s, extraClosed)) { s = addDays(s, 1); k++; }
        if (k < 5 && s < nd1) list.push(s);
    }
    return list;
}

/** Schedule after changing the funding day to `day` on `today`: from the cycle after the current one. */
export function withFundingChange(funding: FundingSchedule, day: number, today: string, extraClosed?: ReadonlySet<string>): { schedule: FundingChange[]; from: string } {
    const cur = currentCycle(today, extraClosed, funding);
    const [y, m] = cur ? [cur.year, cur.month] : parts(today);
    const [ny, nm] = shiftMonth(y, m, 1);
    const from = cycleKey(ny, nm);
    const schedule = [...funding.filter((c) => c.from < from), { from, day }];
    return { schedule, from };
}

export const shiftMonth = (y: number, m: number, k: number): [number, number] => {
    const t = y * 12 + (m - 1) + k;
    return [Math.floor(t / 12), (t % 12) + 1];
};

export type Cycle = { key: string; year: number; month: number; dates: string[]; next: string };

/** The cycle holding the next buy on or after `today`. */
export function currentCycle(today: string, extraClosed?: ReadonlySet<string>, funding?: FundingSchedule): Cycle | null {
    const [y, m] = parts(today);
    for (let k = -1; k <= 1; k++) {
        const [cy, cm] = shiftMonth(y, m, k);
        const dates = buyDates(cy, cm, extraClosed, funding);
        const next = dates.find((d) => d >= today);
        if (next) return { key: `${cy}-${pad(cm)}`, year: cy, month: cm, dates, next };
    }
    return null;
}

/** The cycle a date's buy belongs to, if it is a buy date. */
export function cycleOfDate(s: string, extraClosed?: ReadonlySet<string>, funding?: FundingSchedule) {
    const [y, m] = parts(s);
    for (let k = -1; k <= 0; k++) {
        const [cy, cm] = shiftMonth(y, m, k);
        const dates = buyDates(cy, cm, extraClosed, funding);
        if (dates.includes(s)) return { key: `${cy}-${pad(cm)}`, year: cy, month: cm, dates };
    }
    return null;
}

/**
 * A boundary week (R17): the last buy date of a cycle (`dates`) and the next cycle's d1 fall in the same Monday–Friday
 * week, so that week has two buys. Returns both dates, else null. Pure calendar: no prices.
 */
export function boundaryWeek(dates: readonly string[], nextD1: string | null | undefined): { last: string; d1: string } | null {
    const last = dates.at(-1);
    if (!last || !nextD1 || nextD1 <= last) return null;
    return mondayOf(last) === mondayOf(nextD1) ? { last, d1: nextD1 } : null;
}

/** Today's date in New York, and minutes since midnight there. */
export function nowInNewYork(now = new Date()) {
    const p: Record<string, string> = {};
    for (const x of new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now)) p[x.type] = x.value;
    return { date: `${p.year}-${p.month}-${p.day}`, minutes: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}
