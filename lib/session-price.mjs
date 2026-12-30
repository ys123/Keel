// Shared by order generation and the unbundled window replay. Convert each
// original decimal to a ratio before dividing or subtracting, never afterwards.
function fraction(value) {
    const [mantissa, e = '0'] = String(value).split('e');
    const [whole, digits = ''] = mantissa.split('.');
    const power = Number(e) - digits.length;
    const scale = BigInt('1' + '0'.repeat(Math.abs(power)));
    const n = BigInt(whole + digits);
    return power > 0 ? [n * scale, BigInt(1)] : [n, scale];
}

/** @param {number} close */
export function sessionCents(close, split = 1, dividend = 0) {
    if (![close, split, dividend].every(Number.isFinite) || close <= 0 || split <= 0 || dividend < 0) return 0;
    const [c, cd] = fraction(close), [s, sd] = fraction(split), [d, dd] = fraction(dividend);
    const num = (c * sd * dd - d * cd * s) * BigInt(100);
    const den = cd * s * dd;
    if (num <= 0) return 0;
    const cents = Number((num * BigInt(2) + den) / (den * BigInt(2)));
    return Number.isSafeInteger(cents) ? cents : 0;
}

// Historical opening gaps intentionally use the unrounded, per-new-share value.
/** @param {number} close */
export function sessionReference(close, split = 1, dividend = 0) {
    if (![close, split, dividend].every(Number.isFinite) || close <= 0 || split <= 0 || dividend < 0) return 0;
    const value = close / split - dividend;
    return Number.isFinite(value) && value > 0 ? value : 0;
}
