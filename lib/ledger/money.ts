// Multiply the original base-10 representations before rounding. Binary
// multiplication followed by Math.round loses half cents and treats sales
// differently from purchases. No float-to-string conversion of the product.
export function productCents(qty: number, price: number): number {
    if (!Number.isFinite(qty) || !Number.isFinite(price)) return NaN;
    function parts(value: number): [bigint, number] {
        const [mantissa, power] = Math.abs(value).toString().split('e');
        const [whole, fraction = ''] = mantissa.split('.');
        return [BigInt(whole + fraction), Number(power ?? 0) - fraction.length];
    }
    const [q, qe] = parts(qty);
    const [p, pe] = parts(price);
    const power = qe + pe + 2;
    const scale = BigInt('1' + '0'.repeat(Math.abs(power)));
    const cents = power >= 0 ? q * p * scale : (q * p + scale / BigInt(2)) / scale;
    return Math.sign(qty) * Math.sign(price) * Number(cents) || 0;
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

export const formatCents = (cents: number) =>
    `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
