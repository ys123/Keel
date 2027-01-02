// Multiply the original base-10 representations before rounding. Binary
// multiplication followed by Math.round loses half cents and treats sales
// differently from purchases. No float-to-string conversion of the product.
function decimalParts(value: number): [bigint, number] {
    const [mantissa, power] = Math.abs(value).toString().split('e');
    const [whole, fraction = ''] = mantissa.split('.');
    return [BigInt(whole + fraction), Number(power ?? 0) - fraction.length];
}

export function productCents(qty: number, price: number): number {
    return totalProductCents([[qty, price]]);
}

/** Sum qty × price over several executions in exact decimal, rounding to
 * cents once at the end. Rounding each fill first invents money: two
 * 1.5-share fills at 50.01 are 75.015 each (75.02 rounded, 150.04 total)
 * but exactly 150.03 together (C-03). Half cents round away from zero,
 * as productCents always has. */
export function totalProductCents(pairs: readonly (readonly [number, number])[]): number {
    const terms: [bigint, number][] = [];
    for (const [qty, price] of pairs) {
        if (!Number.isFinite(qty) || !Number.isFinite(price)) return NaN;
        const [q, qe] = decimalParts(qty);
        const [p, pe] = decimalParts(price);
        terms.push([BigInt(Math.sign(qty) * Math.sign(price)) * q * p, qe + pe + 2]);
    }
    if (!terms.length) return 0;
    const minPower = Math.min(...terms.map(([, power]) => power));
    const sum = terms.reduce((total, [term, power]) =>
        total + term * BigInt('1' + '0'.repeat(power - minPower)), BigInt(0));
    if (minPower >= 0) return Number(sum * BigInt('1' + '0'.repeat(minPower))) || 0;
    const scale = BigInt('1' + '0'.repeat(-minPower));
    const magnitude = (sum < BigInt(0) ? -sum : sum) + scale / BigInt(2);
    return Number(sum < BigInt(0) ? -(magnitude / scale) : magnitude / scale) || 0;
}

// Money is integer cents everywhere in the ledger. Share quantities are plain numbers, rounded to 6 decimals after
// aggregation so that 0.1 + 0.2 style float noise never shows up as a holdings difference.

// "$1,234.56", "-$500.00", "($5.00)", "-1234.5", "" -> cents or null. Anything else (text, more than two decimals)
// is null, so a column that isn't money is never read as money.
export function parseCents(raw: string | undefined | null): number | null {
    if (typeof raw !== 'string') return null;
    const text = raw.trim();
    const parens = /^\(.*\)$/.test(text);
    const value = parens ? text.slice(1, -1).trim() : text;
    const match = /^(-\$?|\$-?|\$?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(value);
    if (!match || (parens && match[1].includes('-'))) return null;
    const cents = Number(match[2].replace(/,/g, '')) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
    if (!Number.isSafeInteger(cents)) return null;
    return parens || match[1].includes('-') ? -cents : cents;
}

// "8.25", "1,000", "-3" -> number; "" or text -> null
export function parseQty(raw: string | undefined | null): number | null {
    if (raw?.includes(',') && !/^-?\$?\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw.trim())) return null;
    const s = (raw ?? '').trim().replace(/,/g, '');
    if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
    return Number(s);
}

// "$49.7512" -> 49.7512 (a price can have more than two decimals)
export function parsePrice(raw: string | undefined | null): number | null {
    if (raw?.includes(',') && !/^-?\$?\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw.trim())) return null;
    const s = (raw ?? '').trim().replace(/^\$/, '').replace(/,/g, '');
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    return Number(s);
}

export const roundQty = (q: number) => Math.round(q * 1e6) / 1e6;

// Average cost of a sale or transfer, rounded once to cents. Convert both
// quantities to the same microshare units as holdings before dividing. This
// keeps half-cent ties exact even after summing many fractional executions.
export function removedBasis(costCents: number, sold: number, held: number): number {
    if (sold <= 0 || held <= 0) return 0;
    if (sold >= held) return costCents;
    const total = Math.round(held * 1e6);
    const units = Math.round(sold * 1e6);
    if (!Number.isSafeInteger(costCents) || !Number.isSafeInteger(total) || total === 0) {
        return Math.round(costCents * (sold / held));
    }
    const denominator = BigInt(total);
    return Number((BigInt(costCents) * BigInt(units) + denominator / BigInt(2)) / denominator);
}

/** Round half away from zero (Math.round sends -12.5 to -12; money here rounds it to -13). */
export const roundHalfAway = (x: number): number => Math.sign(x) * Math.round(Math.abs(x) + 1e-9) || 0;

/**
 * (a − b) × qty in cents, exact decimal and unrounded (fractional cents kept): the fill-quality savings
 * scope sums these and rounds once. Float subtraction/multiplication would move half-cent ties.
 */
export function differenceProductCents(a: number, b: number, qty: number): number {
    if (![a, b, qty].every(Number.isFinite)) return NaN;
    const [qa, qae] = decimalParts(qty);
    const terms: [bigint, number][] = [];
    for (const [value, sign] of [[a, 1], [b, -1]] as const) {
        const [p, pe] = decimalParts(value);
        terms.push([BigInt(Math.sign(qty) * Math.sign(value) * sign) * qa * p, qae + pe + 2]);
    }
    const minPower = Math.min(...terms.map(([, power]) => power));
    const sum = terms.reduce((total, [term, power]) =>
        total + term * BigInt('1' + '0'.repeat(power - minPower)), BigInt(0));
    return minPower >= 0
        ? Number(sum * BigInt('1' + '0'.repeat(minPower)))
        : Number(sum) / 10 ** -minPower;
}

/** toFixed without negative zero: -0.001 at 2 digits reads "0.00", never "-0.00" (L2-F5). */
export const fixedText = (x: number, digits = 2): string => {
    const s = x.toFixed(digits);
    return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s;
};

export const formatCents = (cents: number) =>
    `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
