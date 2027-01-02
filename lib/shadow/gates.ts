// Pre-registered gates for shadow signals (T9). Fixed here, on purpose: there is no setting and no screen that can
// change them. A signal's suggested price stays hidden until it passes all of them.
//
//   - at least 26 settled weeks;
//   - on average at least 0.1% cheaper per week than the rule's fill price;
//   - t >= 3 for the weekly edges; with N signals tested at the same time the bar rises by Bonferroni: the one-sided
//     tail probability of t = 3 under a normal, divided by N, turned back into a t.

export const MIN_WEEKS = 26;
/** 0.1% of the week's budget: the gate's edge is the executable (shadow − rule) value ÷ budget
 *  (lib/shadow/simulate.ts). The ideal model's mean edge divides by the rule fill price instead and is
 *  reported for reference only — the two denominators are not interchangeable (L6-14). */
export const MIN_EDGE = 0.001;
export const BASE_T = 3;

// Standard normal CDF tail and inverse (Acklam's rational approximation, relative error under 1.2e-9)
const A = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
const B = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
const C = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
const D = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];

/** Φ⁻¹(p) for 0 < p < 1 */
export function inverseNormal(p: number): number {
    if (p <= 0 || p >= 1) throw new RangeError('p must be in (0, 1)');
    const lo = 0.02425;
    if (p < lo) {
        const q = Math.sqrt(-2 * Math.log(p));
        return (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5]) / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1);
    }
    if (p > 1 - lo) return -inverseNormal(1 - p);
    const q = p - 0.5;
    const r = q * q;
    return ((((((A[0] * r + A[1]) * r + A[2]) * r + A[3]) * r + A[4]) * r + A[5]) * q) / (((((B[0] * r + B[1]) * r + B[2]) * r + B[3]) * r + B[4]) * r + 1);
}

/** 1 − Φ(x), by erfc (Numerical Recipes erfcc, fractional error under 1.2e-7) */
export function upperTail(x: number): number {
    const z = Math.abs(x) / Math.SQRT2;
    const t = 1 / (1 + 0.5 * z);
    const erfc = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
    return x >= 0 ? erfc / 2 : 1 - erfc / 2;
}

/** The t a signal must reach when `tests` signals are tested at once. */
export function tThreshold(tests: number): number {
    if (tests <= 1) return BASE_T;
    return inverseNormal(1 - upperTail(BASE_T) / tests);
}

export type GateResult = {
    weeks: number;
    meanEdge: number | null;
    t: number | null;
    tNeeded: number;
    passed: boolean;
    status: 'collecting' | 'failing' | 'passed';
    /** C-09: 'executable' when the verdict rests on executable-order edges; 'ideal' when only the
     *  continuous-amount model is available, in which case the gate can never pass. */
    basis: 'ideal' | 'executable';
    /** Weeks whose executable orders were identical (edge exactly 0), when executable edges are given. */
    noDifferenceWeeks: number;
    /** The ideal model's mean edge, reported separately; it never unlocks anything by itself. */
    idealMeanEdge: number | null;
};

function stats(edges: number[]): { mean: number | null; t: number | null } {
    const weeks = edges.length;
    const mean = weeks ? edges.reduce((s, x) => s + x, 0) / weeks : null;
    let t: number | null = null;
    if (weeks >= 2 && mean !== null) {
        const sd = Math.sqrt(edges.reduce((s, x) => s + (x - mean) ** 2, 0) / (weeks - 1));
        // A constant series can acquire a tiny nonzero deviation from summation alone.
        t = Number.isFinite(sd) && sd > Number.EPSILON * Math.max(1, Math.abs(mean)) ? mean / (sd / Math.sqrt(weeks)) : null;
    }
    return { mean, t };
}

/**
 * `idealEdges`: one per settled week from the continuous-amount model. `executableEdges`, when present, is
 * the same weeks replayed as executable orders (lib/shadow/simulate.ts settleWeekExecutable) and is the only
 * series that can pass the gate: the ideal model ignores budget, whole shares and leg merging and reported
 * a ~71bp edge for weeks where both sides place the identical order (C-09). Without executable edges the
 * ideal numbers are shown for reference and `passed` stays false however strong they look.
 */
export function evaluateGate(idealEdges: number[], tests: number, executableEdges?: readonly number[]): GateResult {
    const tNeeded = tThreshold(tests);
    const ideal = stats(idealEdges);
    if (!executableEdges) {
        return {
            weeks: idealEdges.length, meanEdge: ideal.mean, t: ideal.t, tNeeded, passed: false,
            status: idealEdges.length < MIN_WEEKS ? 'collecting' : 'failing',
            basis: 'ideal', noDifferenceWeeks: 0, idealMeanEdge: ideal.mean,
        };
    }
    const exec = stats([...executableEdges]);
    const weeks = executableEdges.length;
    const passed = weeks >= MIN_WEEKS && exec.mean !== null && exec.mean >= MIN_EDGE && exec.t !== null && exec.t >= tNeeded;
    return {
        weeks, meanEdge: exec.mean, t: exec.t, tNeeded, passed,
        status: passed ? 'passed' : weeks < MIN_WEEKS ? 'collecting' : 'failing',
        basis: 'executable',
        noDifferenceWeeks: executableEdges.filter((x) => x === 0).length,
        idealMeanEdge: ideal.mean,
    };
}
