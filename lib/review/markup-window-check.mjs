// R55: which history window should the limit markup use? A backtest over stored daily bars, plain .mjs (no build
// step) so scripts/markup-window-check.mjs can run it on the router; its test imports it too. Read only.
//
// For every trading day t taken as a buy date:
//   reference P = the order card's reference (C-22): close of t−1 divided by t's split factor, less t's
//   distribution, in cents (lib/order-calc.ts sessionReference) — never the raw close.
//   markup_t = P95 of the opening gaps up to and including t−1 (never t or later), gaps on the same adjusted
//   prior close (lib/order-calc.ts gapsFromBars). L = floor(P × (1 + markup_t)) (capOf).
//   filled when low_t ≤ L comparing the UNROUNDED low; fill price = open_t when open_t ≤ L, else L.
//   overpay = (fill − open_t) ÷ open_t, percent (positive = dearer than the open).
//   stability = mean absolute change of markup_t between consecutive weeks (first trading day of each week),
//   percentage points.
// Every window is scored on the same days: those with at least MIN_BARS bars before t, so a window longer than the
// history uses all of it (the rule for new listings). The copy of markupFromGaps below must stay identical to
// lib/order-calc.ts; __tests__/markup-window.test.ts checks that on random gaps.
//
// The choice is fixed before looking at the results (README §13 R55): among windows with fill rate ≥ FILL_RATE_FLOOR
// pick the lowest average overpay (compared at 0.01%), ties to the longer window; none qualifies → 60.

export const WINDOWS = [60, 120, 250, 500];
export const FILL_RATE_FLOOR = 0.97;
export const FALLBACK_WINDOW = 60;
export const MIN_BARS = 60;

const DEFAULT_MARKUP = 0.005;
const MARKUP_MIN = 0.003;
const MARKUP_MAX = 0.015;

export function markupFromGaps(gaps, bounds = { min: MARKUP_MIN, max: MARKUP_MAX }) {
    if (gaps.length < 20) return DEFAULT_MARKUP;
    const sorted = [...gaps].sort((a, b) => a - b);
    const q = sorted[Math.floor(0.95 * (sorted.length - 1))];
    const pct = Math.ceil(q * 1000 - 1e-9) / 10;
    return Math.round(Math.min(bounds.max * 100, Math.max(bounds.min * 100, pct)) * 10) / 1000;
}

export const capOf = (P, mk) => Math.floor(P * (1 + mk) + 1e-6);

/** Raw previous close per new share, less the current distribution — the SAME exact-decimal computation
 *  as lib/order-calc.ts sessionReference (L6-12: the binary copy lost a cent at half-cent boundaries,
 *  e.g. 1.13 − 0.095 = 1.035 must round to 104c, not 103c). Keep the two identical;
 *  __tests__/fix2-b-measurement.test.ts grids them against each other. */
export function sessionReference(close, split = 1, dividend = 0) {
    if (split === 1 && dividend === 0) return Number.isFinite(close) && close > 0 ? close : 0;
    if (![close, split, dividend].every(Number.isFinite) || close <= 0 || split <= 0 || dividend < 0) return 0;
    const rational = (value) => {
        const [mantissa, power] = value.toString().split('e');
        const [whole, fraction = ''] = mantissa.split('.');
        const digits = BigInt(whole + fraction);
        const exponent = Number(power ?? 0) - fraction.length;
        return exponent >= 0
            ? [digits * BigInt('1' + '0'.repeat(exponent)), BigInt(1)]
            : [digits, BigInt('1' + '0'.repeat(-exponent))];
    };
    const [closeNum, closeDen] = rational(close);
    const [splitNum, splitDen] = rational(split);
    const [divNum, divDen] = rational(dividend);
    let num = closeNum * splitDen * divDen - divNum * closeDen * splitNum;
    let den = closeDen * splitNum * divDen;
    if (num <= BigInt(0)) return 0;
    let a = num, b = den;
    while (b) { [a, b] = [b, a % b]; }
    num /= a; den /= a;
    let rest = den, twos = 0, fives = 0;
    while (rest % BigInt(2) === BigInt(0)) { rest /= BigInt(2); twos++; }
    while (rest % BigInt(5) === BigInt(0)) { rest /= BigInt(5); fives++; }
    let scaled, places;
    if (rest === BigInt(1)) {
        places = Math.max(twos, fives);
        scaled = num * BigInt(2) ** BigInt(places - twos) * BigInt(5) ** BigInt(places - fives);
    } else {
        places = 12;
        scaled = (BigInt(2) * num * BigInt(10) ** BigInt(places) + den) / (BigInt(2) * den);
    }
    const digits = scaled.toString().padStart(places + 1, '0');
    const text = places ? `${digits.slice(0, -places)}.${digits.slice(-places).replace(/0+$/, '')}` : digits;
    const price = Number(text.endsWith('.') ? text.slice(0, -1) : text);
    return Number.isFinite(price) && price > 0 ? price : 0;
}

/** Opening gaps ending at bar `lastIndex`, newest `max` of them (lib/order-calc.ts gapsFromBars): the prior
 *  close is split/distribution-adjusted exactly as the order reference is (C-22). */
export function gapsFromBars(bars, lastIndex, max) {
    const gaps = [];
    for (let i = lastIndex; i >= 1 && gaps.length < max; i--) {
        const prior = sessionReference(bars[i - 1].close, bars[i].splitFactor, bars[i].divCash);
        if (bars[i].open > 0 && prior > 0) gaps.push(bars[i].open / prior - 1);
    }
    return gaps;
}

/** reference/QQQ.csv: `datetime;open;high;low;close;volume`, newest first. Returns bars oldest first. */
export function parseSemicolonCsv(text) {
    const rows = [];
    for (const line of text.split(/\r?\n/)) {
        const [date, open, high, low, close] = line.split(';');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) continue;
        const b = { date, open: Number(open), high: Number(high), low: Number(low), close: Number(close) };
        if ([b.open, b.high, b.low, b.close].every((x) => Number.isFinite(x) && x > 0)) rows.push(b);
    }
    return rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// Exact decimal cents, half away from zero — Math.round(d * 100) loses half cents in binary (L6-12),
// the same reason lib/ledger/money.ts productCents works on the decimal representation.
const cents = (d) => {
    if (!Number.isFinite(d)) return NaN;
    const scaled = d * 100;
    // Away from a half-cent boundary binary rounding is exact enough; only the boundary needs decimal.
    if (Math.abs(Math.abs(scaled) % 1 - 0.5) > 1e-6) return Math.round(scaled);
    const [mantissa, power] = Math.abs(d).toString().split('e');
    const [whole, fraction = ''] = mantissa.split('.');
    const digits = BigInt(whole + fraction);
    const exponent = Number(power ?? 0) - fraction.length + 2;
    let magnitude;
    if (exponent >= 0) magnitude = digits * BigInt('1' + '0'.repeat(exponent));
    else {
        const scale = BigInt('1' + '0'.repeat(-exponent));
        magnitude = (digits + scale / BigInt(2)) / scale;
    }
    return Number(d < 0 ? -magnitude : magnitude) || 0;
};

// Monday of the date's week, as a key
function weekKey(date) {
    const t = new Date(`${date}T12:00:00Z`);
    t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
    return t.toISOString().slice(0, 10);
}

/** One buy day t (index into bars, oldest first) with window `w`. Uses bars[0..t−1] for the limit, bars[t] for the fill.
 *  C-22: P is the order card's adjusted reference and the low/open are compared to L unrounded — rounding the
 *  low to cents first flipped the touch verdict on days like low 50.154 vs limit 50.15. */
export function dayResult(bars, t, w) {
    const P = cents(sessionReference(bars[t - 1].close, bars[t].splitFactor, bars[t].divCash));
    const markup = markupFromGaps(gapsFromBars(bars, t - 1, w));
    const L = capOf(P, markup);
    const open = cents(bars[t].open);
    const filled = bars[t].low * 100 <= L;
    const fill = filled ? (bars[t].open * 100 <= L ? open : L) : null;
    return { date: bars[t].date, P, markup, L, open, filled, fill, overpayPct: fill === null ? null : ((fill - open) / open) * 100 };
}

/**
 * One row per window over bars (oldest first). `from` (date) limits the scored days, e.g. the last 10 years.
 * @param {{ date: string, open: number, high: number, low: number, close: number }[]} bars
 * @param {{ windows?: number[], from?: string | null }} [options]
 */
export function backtestWindows(bars, { windows = WINDOWS, from = null } = {}) {
    const start = MIN_BARS + 1; // t − 1 ≥ MIN_BARS: 60 gaps behind every scored day
    return windows.map((w) => {
        let days = 0, filled = 0, overpay = 0;
        const weekly = [];
        let lastWeek = null;
        for (let t = start; t < bars.length; t++) {
            if (from && bars[t].date < from) continue;
            const r = dayResult(bars, t, w);
            days++;
            if (r.filled) { filled++; overpay += r.overpayPct; }
            const wk = weekKey(r.date);
            if (wk !== lastWeek) { weekly.push(r.markup); lastWeek = wk; }
        }
        let change = 0;
        for (let k = 1; k < weekly.length; k++) change += Math.abs(weekly[k] - weekly[k - 1]);
        return {
            window: w,
            days,
            filled,
            fillRate: days ? filled / days : null,
            avgOverpayPct: filled ? overpay / filled : null,
            stabilityPp: weekly.length > 1 ? (change / (weekly.length - 1)) * 100 : null,
        };
    });
}

/** The fixed rule: fill rate ≥ 97%, then lowest overpay (0.01% steps), ties to the longer window; else 60. */
export function chooseWindow(rows) {
    const ok = rows.filter((r) => r.fillRate !== null && r.fillRate >= FILL_RATE_FLOOR - 1e-12 && r.avgOverpayPct !== null);
    if (!ok.length) return FALLBACK_WINDOW;
    const key = (r) => Math.round(r.avgOverpayPct * 100);
    ok.sort((a, b) => key(a) - key(b) || b.window - a.window);
    return ok[0].window;
}

/** Printable lines (markdown table) for the script, the PR and the guide. */
export function formatBacktest(symbol, bars, rows) {
    const pct = (x, d = 2) => (x === null ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(d)}%`);
    const lines = [
        `Markup window backtest ${symbol} · bars ${bars[0]?.date ?? '—'} … ${bars.at(-1)?.date ?? '—'} · ${rows[0]?.days ?? 0} buy days`,
        '| window | buy days | filled same day | avg vs open | weekly markup change |',
        '|---|---|---|---|---|',
    ];
    for (const r of rows) {
        lines.push(`| ${r.window} | ${r.days} | ${r.fillRate === null ? '—' : `${(r.fillRate * 100).toFixed(2)}%`} | ${pct(r.avgOverpayPct, 3)} | ${r.stabilityPp === null ? '—' : `${r.stabilityPp.toFixed(3)} pp`} |`);
    }
    lines.push(`Rule: fill rate >= ${FILL_RATE_FLOOR * 100}%, lowest avg vs open rounded to 0.01% (so -0.017% and -0.019% tie at -0.02%), ties to the longer window, none -> ${FALLBACK_WINDOW}. Choice: ${chooseWindow(rows)}`);
    return lines;
}

/**
 * The script's arguments: symbols, and `--csv file` (the file name is not a symbol). Without --csv every argument is a
 * symbol (an earlier version dropped the first one, so `QQQI QQQ` printed only QQQ and `QQQI` alone printed usage).
 * @param {string[]} args
 * @returns {{ symbols: string[], csv: string | null, ok: boolean }}
 */
export function parseArgs(args) {
    const csvAt = args.indexOf('--csv');
    const csv = csvAt >= 0 ? (args[csvAt + 1] ?? null) : null;
    const symbols = args.filter((a, i) => i !== csvAt && (csvAt < 0 || i !== csvAt + 1)).map((s) => s.trim().toUpperCase());
    const ok = symbols.length > 0 && symbols.every((s) => /^[A-Z][A-Z0-9.-]{0,9}$/.test(s)) && (csvAt < 0 || !!csv);
    return { symbols, csv, ok };
}
