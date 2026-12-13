// JSON for /api/background with Dates kept as Dates (a server action used to carry them).
const DATE = '$date';

export const toWire = (value: unknown): string => JSON.stringify(value === undefined ? { [DATE]: null, u: 1 } : value, function (this: Record<string, unknown>, key: string, v: unknown) {
    const raw = this[key];
    return raw instanceof Date ? { [DATE]: raw.toISOString() } : v;
});

export const fromWire = (text: string): unknown => {
    if (!text) return undefined;
    const parsed = JSON.parse(text, (_k, v) => {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            const keys = Object.keys(v);
            if (keys.length === 1 && keys[0] === DATE && typeof v[DATE] === 'string') return new Date(v[DATE]);
        }
        return v;
    });
    return parsed && typeof parsed === 'object' && (parsed as Record<string, unknown>)[DATE] === null && (parsed as Record<string, unknown>).u === 1 ? undefined : parsed;
};
