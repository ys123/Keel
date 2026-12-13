import { describe, expect, it } from 'vitest';
import { fromWire, toWire } from '@/lib/background/wire';

describe('/api/background wire format', () => {
    it('keeps Dates, nulls and nested values', () => {
        const v = { at: new Date('2026-12-13T10:00:00Z'), rows: [{ d: new Date(0), n: 1 }], none: null, s: 'x' };
        expect(fromWire(toWire(v))).toEqual(v);
    });
    it('undefined and null results come back as they went', () => {
        expect(fromWire(toWire(undefined))).toBeUndefined();
        expect(fromWire(toWire(null))).toBeNull();
    });
    it('a plain object with a $date key that is not a lone date stays an object', () => {
        expect(fromWire(toWire({ $date: 'x', other: 1 }))).toEqual({ $date: 'x', other: 1 });
    });
});
