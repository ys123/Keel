/** Quote and selected history values must keep cents even above $1,000. */
export function chartPrice(value: number | null): string {
    return value === null || !Number.isFinite(value) ? '—' : value.toFixed(2);
}
