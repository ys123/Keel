// R49: the review protocol, registered now for the review on REVIEW_DATE. Constants only, on purpose (like
// lib/shadow/gates.ts): no setting and no screen can change them, and a test pins them. Changing one means a new
// protocol version: lib/review/protocol-store.ts snapshots every version in behavior_events, and /performance lists them.
//
// Five questions, each with its metric, its criterion and what follows:
//   1 timing      per cycle (A − B) ÷ B (R36). 95% interval holds 0 → weekly timing has no measurable effect: keep buying weekly.
//   2 splitVsLump per cycle (p1 − A) ÷ A (R36). Only when the whole interval is below 0 (weekly buying cost more) AND
//                 off-plan fills = 0 AND mean regret ≤ REGRET_MAX does "buy once a month" become an option to discuss
//                 (still through the cooling-off period, the user decides).
//   3 focus       T10's alternating trial: at least FOCUS_MIN_BLOCKS finished four-week blocks with focus on and as many
//                 with it off (two quarters), then compare off-plan fills, page views and regret.
//   4 withholding the ledger's actual withholding rate (R47) against the setting: more than WITHHOLDING_GAP apart →
//                 set it to the ledger's rate (a correction of fact, no cooling-off).
//   5 idle        average days deposits and distributions wait before they are spent (R50): over IDLE_DAYS_LIMIT →
//                 look for the cause (a missed order, a wrong funding day); the rule stays.
//   6 limitNet    (v2, R56) the limit rule's net effect since the start, cents: Σ(open − fill) × shares minus what
//                 missed buys cost (lib/review/fill-quality.ts). Below 0 over at least MIN_N cycles → listed at the
//                 review; the window or the markup only change through a new protocol version.
//
// Interval: mean ± t(0.975, n−1) × sd ÷ √n, nothing under MIN_N. Smallest detectable difference (80% power, two-sided
// 5%): MDE ≈ MDE_FACTOR × sd ÷ √n. A question whose interval is wider than PRECISION_PCT on either side gets
// "too few cycles: do not change a rule on this".
//
// Version 2 (R55): the limit markup's look-back window moved from 60 sessions to MARKUP_WINDOW on MARKUP_WINDOW_SINCE,
// after the backtest in scripts/markup-window-check.mjs. It is a change of the order rule, so it is part of the
// protocol: the cycle review (lib/review/cycle.ts) tags each cycle with the window in force and keeps the cycles
// before and after the change apart.
//
// Version 3 (2027-01-02, measurement fixes C-06/C-08/C-13): the questions, thresholds and review date are unchanged;
// what changed is how the samples are measured, effective for readings from 2027-01-02 on. (a) Questions 1-2 take
// one sample per funding cycle, not per symbol, exclude cycles before the plan's first cycle, and keep a zero-buy
// cycle in the denominator (lib/review/cycle.ts protocolCycleSamples). (b) Aggregation noise is removed before any
// boundary comparison and comparisons use NOISE_PCT tolerance, so float tail residue cannot flip a verdict.
// (c) Question 6 is the cumulative net since the start below 0 over at least MIN_N counted cycles — the caliber
// the code and page always used; the guide's "at least three cycles each negative" wording was wrong and is fixed.
// Readings taken under v2 keep their v2 snapshot in the version list; v3 does not silently rewrite them.
//
// Version 4 (2027-01-02, PR #177 fix round B): (a) the zero-buy denominator is completed — a confirmed/marked
// zero-buy cycle before the first buy or after buying stops occupies it, and an incomplete cycle is named
// instead of vanishing or being zero-filled (B-2; the v3 definition direction is unchanged, its
// implementation was incomplete). (b) L3-10: a minimum economic difference, MIN_ECONOMIC_PCT. The research
// package required such a threshold but named no value (and warned the 0.5pp precision gate is not one);
// 0.1pp is borrowed from the shadow gate's existing MIN_EDGE = 0.1% (lib/shadow/gates.ts) as the system's
// standing "worth acting on" difference, recorded here so Yang can change it in a later version. Question 2
// opens only when the whole interval is below −MIN_ECONOMIC_PCT; question 1 is met when the whole interval
// lies inside ±MIN_ECONOMIC_PCT (an effect too small to act on), not only when it contains 0.

import { MARKUP_WINDOW, MARKUP_WINDOW_BEFORE, MARKUP_WINDOW_SINCE } from '@/lib/order-calc';

export const PROTOCOL_VERSION = 4;
/** C-08: percent values within this of zero are float/aggregation noise, never evidence. 1e-6 of a percent
 *  is 0.0001 bp — far below any economic difference, far above double-precision residue at these magnitudes. */
export const NOISE_PCT = 1e-6;
/** L3-10 (v4): smallest per-cycle difference, in percentage points, worth acting on. Borrowed from the
 *  shadow gate's MIN_EDGE = 0.1% — the research package required a minimum economic difference but named
 *  no value; this is the system's existing threshold, to be confirmed or changed by Yang in a new version.
 *  A consistent −0.0001% is real but economically negligible and must not open the monthly discussion. */
export const MIN_ECONOMIC_PCT = 0.1;
export const REVIEW_DATE = '2027-06-07';
export const MDE_FACTOR = 2.8;
export const MIN_N = 3;
/** Half-width of the 95% interval (percent) a cycle question needs before it can say anything. Tentative. */
export const PRECISION_PCT = 0.5;
export const WITHHOLDING_GAP = 0.02;
export const IDLE_DAYS_LIMIT = 7;
export const REGRET_MAX = 2;
export const FOCUS_MIN_BLOCKS = 3;

export const QUESTION_IDS = ['timing', 'splitVsLump', 'focus', 'withholding', 'idle', 'limitNet'] as const;
export type QuestionId = (typeof QUESTION_IDS)[number];

/** Every constant of this version, as one object: the snapshot written to behavior_events. */
export const PROTOCOL = {
    version: PROTOCOL_VERSION,
    reviewDate: REVIEW_DATE,
    markupWindow: { window: MARKUP_WINDOW, before: MARKUP_WINDOW_BEFORE, since: MARKUP_WINDOW_SINCE, reason: 'backtest (scripts/markup-window-check.mjs)' },
    mdeFactor: MDE_FACTOR,
    minN: MIN_N,
    precisionPct: PRECISION_PCT,
    withholdingGap: WITHHOLDING_GAP,
    idleDaysLimit: IDLE_DAYS_LIMIT,
    regretMax: REGRET_MAX,
    focusMinBlocks: FOCUS_MIN_BLOCKS,
    measurement: {
        since: '2027-01-02',
        cycleSampleUnit: 'one sample per funding cycle (symbols combined by dollars); pre-plan cycles excluded; zero-buy cycles stay in the denominator at zero (before first buy / after stopping only with confirmed amount or marked order evidence); incomplete cycles named, never zero-filled',
        noisePct: NOISE_PCT,
        minEconomicPct: MIN_ECONOMIC_PCT,
        limitNetCaliber: 'cumulative net since the start < 0 over >= 3 counted cycles (not three individually negative cycles)',
    },
    questions: [
        { id: 'timing', metric: '(A-B)/B per cycle, %', criterion: '95% interval inside +/-0.1pp (minimum economic difference)', then: 'keep buying weekly' },
        { id: 'splitVsLump', metric: '(p1-A)/A per cycle, %', criterion: 'interval entirely below -0.1pp (minimum economic difference) and off-plan fills = 0 and mean regret <= 2', then: 'monthly lump buy becomes an option to discuss (cooling-off applies)' },
        { id: 'focus', metric: 'off-plan fills, page views, regret per 4-week block, focus on vs off', criterion: '>= 3 finished blocks in each state', then: 'compare and decide on focus mode' },
        { id: 'withholding', metric: 'ledger withholding rate vs setting', criterion: 'gap > 2 percentage points', then: 'set the rate to the ledger value (no cooling-off)' },
        { id: 'idle', metric: 'average days cash waits before it is spent', criterion: '> 7 days', then: 'look for the cause; the rule stays' },
        { id: 'limitNet', metric: 'limit savings minus missed-buy cost since the start, cents', criterion: 'net < 0 over >= 3 cycles', then: 'list it at the review; the limit rule changes only through a new protocol version' },
    ] as { id: QuestionId; metric: string; criterion: string; then: string }[],
} as const;
export type ProtocolConstants = typeof PROTOCOL;

// Student t, 97.5th percentile. df ≤ 12 match reference/review_checks.py's table; up to 30 the usual three-decimal table;
// past 30 the Cornish-Fisher expansion around z (error under 1e-3).
const T975: Record<number, number> = {
    1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228, 11: 2.201, 12: 2.179,
    13: 2.160, 14: 2.145, 15: 2.131, 16: 2.120, 17: 2.110, 18: 2.101, 19: 2.093, 20: 2.086, 21: 2.080, 22: 2.074, 23: 2.069,
    24: 2.064, 25: 2.060, 26: 2.056, 27: 2.052, 28: 2.048, 29: 2.045, 30: 2.042,
};
const Z975 = 1.959964;

export function t975(df: number): number {
    if (df < 1) return Infinity;
    if (T975[df]) return T975[df];
    const z = Z975;
    return z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2);
}

export const mde = (sd: number, n: number): number => (n > 0 ? (MDE_FACTOR * sd) / Math.sqrt(n) : Infinity);

export type Sample = { n: number; mean: number | null; sd: number | null; lo: number | null; hi: number | null; mde: number | null; enough: boolean };

/** Mean, sample sd, 95% t interval and MDE of a sample (percent in, percent out). Under MIN_N: counts only.
 *  C-08: values within NOISE_PCT of zero are snapped to exactly zero first, so splitting one economic trade
 *  into several fills (or reordering them) cannot manufacture a nonzero mean or interval bound. */
export function summarizeSample(raw: readonly number[]): Sample {
    const xs = raw.map((x) => (Math.abs(x) <= NOISE_PCT ? 0 : x));
    const n = xs.length;
    if (n < MIN_N) return { n, mean: n ? xs.reduce((s, x) => s + x, 0) / n : null, sd: null, lo: null, hi: null, mde: null, enough: false };
    const mean = xs.reduce((s, x) => s + x, 0) / n;
    const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1));
    const half = (t975(n - 1) * sd) / Math.sqrt(n);
    return { n, mean, sd, lo: mean - half, hi: mean + half, mde: mde(sd, n), enough: true };
}

/** Whole months from `today` to REVIEW_DATE: about how many more cycles each series gets. */
export function cyclesUntilReview(today: string, reviewDate = REVIEW_DATE): number {
    if (today >= reviewDate) return 0;
    const [y1, m1, d1] = today.split('-').map(Number);
    const [y2, m2, d2] = reviewDate.split('-').map(Number);
    return Math.max(0, (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0));
}

export type QuestionStatus = 'running' | 'insufficient' | 'met';

export type CycleQuestion = {
    id: 'timing' | 'splitVsLump';
    sample: Sample;
    projectedN: number;          // about this many cycles by REVIEW_DATE
    projectedMde: number | null; // at today's sd
    status: QuestionStatus;
    option: boolean;             // splitVsLump only: "buy once a month" may be discussed
};

export type FocusQuestion = { id: 'focus'; onBlocks: number; offBlocks: number; on: { offPlanFills: number | null; pageViews: number | null; regretMean: number | null }; off: { offPlanFills: number | null; pageViews: number | null; regretMean: number | null }; status: QuestionStatus };
export type WithholdingQuestion = { id: 'withholding'; actual: number | null; setting: number; gap: number | null; status: QuestionStatus };
export type IdleQuestion = { id: 'idle'; waitDays: number | null; status: QuestionStatus };
export type LimitNetQuestion = { id: 'limitNet'; netCents: number | null; savingsCents: number | null; missedCents: number | null; pending: number; cycles: number; status: QuestionStatus };
export type ProtocolQuestion = CycleQuestion | FocusQuestion | WithholdingQuestion | IdleQuestion | LimitNetQuestion;

export type ProtocolInput = {
    today: string;
    /** One value per finished cycle, percent */
    timingPct: number[];
    splitVsLumpPct: number[];
    /** Distinct account × symbol series the cycles come from (each adds one cycle a month) */
    series: number;
    offPlanFills: number;
    regretMean: number | null;
    focus: { on: FocusQuestion['on'] & { blocks: number }; off: FocusQuestion['off'] & { blocks: number } };
    withholding: { actual: number | null; setting: number };
    idle: { waitDays: number | null };
    /** R56: since the start; cycles = cycles with a buy or a missed buy. null: no fills yet */
    limitNet?: { netCents: number; savingsCents: number; missedCents: number; pending: number; cycles: number } | null;
};

function cycleQuestion(id: CycleQuestion['id'], xs: number[], input: ProtocolInput): CycleQuestion {
    const sample = summarizeSample(xs);
    const projectedN = sample.n + cyclesUntilReview(input.today) * Math.max(1, input.series);
    const projectedMde = sample.sd !== null ? mde(sample.sd, projectedN) : null;
    const precise = sample.enough && sample.lo !== null && sample.hi !== null && (sample.hi - sample.lo) / 2 <= PRECISION_PCT;
    let status: QuestionStatus = !precise ? 'insufficient' : 'running';
    let option = false;
    // L3-10: inside ±MIN_ECONOMIC_PCT the effect is too small to act on, whether or not it contains 0.
    if (precise && id === 'timing' && sample.lo! >= -MIN_ECONOMIC_PCT && sample.hi! <= MIN_ECONOMIC_PCT) status = 'met';
    // The whole interval must clear the minimum economic difference, not merely sit below zero (C-08/L3-10).
    if (precise && id === 'splitVsLump' && sample.hi! < -MIN_ECONOMIC_PCT && input.offPlanFills === 0 && input.regretMean !== null && input.regretMean <= REGRET_MAX) {
        status = 'met';
        option = true;
    }
    return { id, sample, projectedN, projectedMde, status, option };
}

/** The six rows of the protocol panel. Pure. */
export function evaluateProtocol(input: ProtocolInput): ProtocolQuestion[] {
    const { on, off } = input.focus;
    const focusEnough = on.blocks >= FOCUS_MIN_BLOCKS && off.blocks >= FOCUS_MIN_BLOCKS;
    const { actual, setting } = input.withholding;
    const gap = actual === null ? null : actual - setting;
    const wait = input.idle.waitDays;
    return [
        cycleQuestion('timing', input.timingPct, input),
        cycleQuestion('splitVsLump', input.splitVsLumpPct, input),
        {
            id: 'focus', onBlocks: on.blocks, offBlocks: off.blocks,
            on: { offPlanFills: on.offPlanFills, pageViews: on.pageViews, regretMean: on.regretMean },
            off: { offPlanFills: off.offPlanFills, pageViews: off.pageViews, regretMean: off.regretMean },
            status: focusEnough ? 'met' : 'insufficient',
        },
        { id: 'withholding', actual, setting, gap, status: gap === null ? 'insufficient' : Math.abs(gap) > WITHHOLDING_GAP + 1e-12 ? 'met' : 'running' },
        { id: 'idle', waitDays: wait, status: wait === null ? 'insufficient' : wait > IDLE_DAYS_LIMIT ? 'met' : 'running' },
        limitNetQuestion(input.limitNet ?? null),
    ];
}

function limitNetQuestion(x: ProtocolInput['limitNet'] | null): LimitNetQuestion {
    if (!x) return { id: 'limitNet', netCents: null, savingsCents: null, missedCents: null, pending: 0, cycles: 0, status: 'insufficient' };
    const status: QuestionStatus = x.cycles < MIN_N ? 'insufficient' : x.netCents < 0 ? 'met' : 'running';
    return { id: 'limitNet', ...x, status };
}

/** Stable text of a constants object, for comparing snapshots. */
export function protocolKey(c: unknown): string {
    const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort)
        : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])])) : v;
    return JSON.stringify(sort(c));
}
