import { describe, expect, it } from 'vitest';
import { cardGate, cashShort, importState } from '@/lib/order-guard';

describe('the order card’s guards (R39, B129, B130)', () => {
    it('B129: 36 days since the last import: no limit or quantity, with the reason; 35 days: normal', () => {
        expect(importState('2026-11-04', '2026-12-10')).toEqual({ state: 'stale', days: 36 });
        expect(cardGate({ importState: importState('2026-11-04', '2026-12-10'), reservedCents: 100, cashCents: 1_000_000 })).toEqual({ kind: 'import_stale', days: 36 });
        expect(importState('2026-11-05', '2026-12-10')).toEqual({ state: 'ok', days: 35 });
        expect(cardGate({ importState: importState('2026-11-05', '2026-12-10'), reservedCents: 100, cashCents: 1_000_000 })).toBeNull();
        // G6 B4 tightening: never imported with no cash evidence blocks copy/mark (trial numbers only);
        // manual bookkeeping that yields ledger cash passes without a CSV import
        expect(cardGate({ importState: importState(null, '2026-12-10'), reservedCents: 100, cashCents: null }))
            .toEqual({ kind: 'cash_unknown', reservedCents: 100 });
        expect(cardGate({ importState: importState(null, '2026-12-10'), reservedCents: 100, cashCents: 100_000 })).toBeNull();
    });
    it('B130: frozen total one cent over the ledger cash: flagged (no copy buttons); equal: fine; unknown cash blocks', () => {
        const ok = importState('2026-12-01', '2026-12-10');
        expect(cardGate({ importState: ok, reservedCents: 50_001, cashCents: 50_000 })).toEqual({ kind: 'cash_short', reservedCents: 50_001, cashCents: 50_000 });
        expect(cardGate({ importState: ok, reservedCents: 50_000, cashCents: 50_000 })).toBeNull();
        expect(cardGate({ importState: ok, reservedCents: 50_001, cashCents: null })).toEqual({ kind: 'cash_unknown', reservedCents: 50_001 });
        expect(cashShort(1, 0)).toBe(true);
    });
    it('G6 B5: an unverified corporate action blocks until verified or attested', () => {
        const ok = importState('2026-12-01', '2026-12-10');
        expect(cardGate({ importState: ok, reservedCents: 100, cashCents: 100_000, actionUnknown: true }))
            .toEqual({ kind: 'action_unknown', reservedCents: 100 });
        expect(cardGate({ importState: ok, reservedCents: 100, cashCents: 100_000, actionUnknown: false })).toBeNull();
    });
    it('a stale ledger wins over cash short', () => {
        expect(cardGate({ importState: { state: 'stale', days: 40 }, reservedCents: 9, cashCents: 1 })).toEqual({ kind: 'import_stale', days: 40 });
    });
});
