import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { parseCents, parseQty } from '@/lib/ledger/money';
import { parseCsv } from '@/lib/ledger/csv';
import { parseSchwabCsv, parseSchwabDate } from '@/lib/ledger/schwab-csv';
import { deriveHoldings, newRows, reconcile } from '@/lib/ledger/derive';
import type { LedgerRow } from '@/lib/ledger/types';

// Synthetic, shaped like a Schwab History export: it reproduces the acceptance numbers of requirements §11
// (QQQI 11.77 shares, cash $6.54). The real November export is checked at gate 1.
const SAMPLE = readFileSync(`${__dirname}/fixtures/schwab-history-synthetic.csv`, 'utf8');
const rowsOf = (text: string) => {
    const r = parseSchwabCsv(text);
    if (!r.ok) throw new Error(r.reason);
    return r.rows;
};

describe('money', () => {
    it('reads broker amounts as integer cents', () => {
        expect(parseCents('$1,234.56')).toBe(123456);
        expect(parseCents('-$500.00')).toBe(-50000);
        expect(parseCents('($5.00)')).toBe(-500);
        expect(parseCents('$0.1')).toBe(10);
        expect(parseCents('')).toBeNull();
        expect(parseCents('$1.234')).toBeNull();
        expect(parseCents('abc')).toBeNull();
    });
    it('reads fractional quantities', () => {
        expect(parseQty('8.25')).toBe(8.25);
        expect(parseQty('1,000')).toBe(1000);
        expect(parseQty('')).toBeNull();
    });
});

describe('csv', () => {
    it('handles quotes, commas, doubled quotes and CRLF', () => {
        expect(parseCsv('﻿"a,b","c ""d"""\r\n1,2\r\n')).toEqual([['a,b', 'c "d"'], ['1', '2']]);
    });
});

describe('Schwab CSV', () => {
    it('gives the §11 acceptance result: QQQI 11.77 shares, cash $6.54', () => {
        const h = deriveHoldings(rowsOf(SAMPLE));
        expect(h.positions).toEqual({ QQQI: 11.77 });
        expect(h.cashCents).toBe(654);
    });

    it('classifies each Action and keeps both dates of an "as of" row', () => {
        const rows = rowsOf(SAMPLE);
        expect(rows.map((r) => (r.kind === 'fill' ? 'fill' : r.type))).toEqual(['other', 'distribution', 'fill', 'fill', 'deposit', 'deposit']);
        expect(rows[1]).toMatchObject({ postedDate: '2026-11-26', effectiveDate: '2026-11-25', amountCents: 120 });
    });

    it('skips the title and total lines', () => {
        const r = parseSchwabCsv(SAMPLE);
        expect(r.ok && r.skippedLines).toBe(2);
    });

    it('stops on an Action it has not seen, until the user classifies it', () => {
        const text = SAMPLE.replace('"MoneyLink Transfer"', '"Journal"');
        const r = parseSchwabCsv(text);
        expect(r).toMatchObject({ ok: false, reason: 'unknown-actions', unknown: [{ action: 'Journal', count: 1 }] });
        const ok = parseSchwabCsv(text, { Journal: 'deposit' });
        expect(ok.ok && deriveHoldings(ok.rows).cashCents).toBe(654);
    });

    it('refuses a file without the History header', () => {
        expect(parseSchwabCsv('a,b,c\n1,2,3')).toEqual({ ok: false, reason: 'no-header' });
    });

    it('warns when quantity × price does not match Amount, and uses Amount', () => {
        const r = parseSchwabCsv(SAMPLE.replace('"-$412.50"', '"-$412.60"'));
        expect(r.ok && r.warnings).toHaveLength(1);
        expect(r.ok && deriveHoldings(r.rows).cashCents).toBe(644);
    });

    it('keeps two identical rows in one file as two entries', () => {
        const dup = SAMPLE.replace(/("11\/10\/2026","Buy".*\n)/, '$1$1');
        const rows = rowsOf(dup);
        expect(new Set(rows.map((r) => r.sourceRef)).size).toBe(rows.length);
        expect(deriveHoldings(rows).positions.QQQI).toBe(20.02);
    });

    it('parses "as of" dates', () => {
        expect(parseSchwabDate('11/10/2026 as of 11/09/2026')).toEqual({ postedDate: '2026-11-10', effectiveDate: '2026-11-09' });
        expect(parseSchwabDate('Transactions Total')).toBeNull();
    });
});

// Roadmap "导入不重不漏": importing the same file twice, in any order, or rebuilding from scratch gives the same ledger.
describe('import is idempotent (property tests)', () => {
    const lines = SAMPLE.split('\n').filter((l) => /^"\d/.test(l));
    const head = SAMPLE.split('\n').slice(0, 2).join('\n');
    const fileOf = (ls: string[]) => `${head}\n${ls.join('\n')}\n`;
    const apply = (ledger: LedgerRow[], incoming: LedgerRow[]) => [...ledger, ...newRows(new Set(ledger.map((r) => r.sourceRef)), incoming)];
    const state = (ledger: LedgerRow[]) => deriveHoldings(ledger);

    it('the same file twice changes nothing', () => {
        const once = apply([], rowsOf(SAMPLE));
        expect(state(apply(once, rowsOf(SAMPLE)))).toEqual(state(once));
        expect(apply(once, rowsOf(SAMPLE))).toHaveLength(once.length);
    });

    it('any order of rows, any split into overlapping files, gives the same holdings', () => {
        fc.assert(fc.property(
            fc.shuffledSubarray(lines, { minLength: lines.length, maxLength: lines.length }),
            fc.nat(lines.length), fc.nat(lines.length),
            (shuffled, a, b) => {
                const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
                // two exports whose date ranges overlap
                let ledger = apply([], rowsOf(fileOf(shuffled.slice(0, hi))));
                ledger = apply(ledger, rowsOf(fileOf(shuffled.slice(lo))));
                expect(state(ledger)).toEqual(state(rowsOf(SAMPLE)));
            },
        ));
    });
});

describe('reconcile', () => {
    it('requires exact cash and share agreement', () => {
        const ledger = { positions: { QQQI: 11.77 }, cashCents: 654 };
        expect(reconcile(ledger, { positions: { QQQI: 11.77 }, cashCents: 654 }).ok).toBe(true);
        expect(reconcile(ledger, { positions: { QQQI: 11.77 }, cashCents: 655 }).ok).toBe(false);
        expect(reconcile(ledger, { positions: { QQQI: 11.77 }, cashCents: 656 }).ok).toBe(false);
        const r = reconcile(ledger, { positions: { QQQI: 11.77, SCHD: 1 }, cashCents: 654 });
        expect(r.ok).toBe(false);
        expect(r.positions).toContainEqual({ symbol: 'SCHD', ledger: 0, statement: 1, diff: -1 });
    });
});

describe('Schwab CSV: Action names that look like object keys', () => {
    const csv = (action: string) => [
        '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
        `"11/10/2026","${action}","QQQI","X","","","","$1.00"`,
    ].join('\n');

    it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('treats "%s" as an unknown Action', (action) => {
        const r = parseSchwabCsv(csv(action));
        expect(r).toMatchObject({ ok: false, reason: 'unknown-actions', unknown: [{ action, count: 1 }] });
    });

    it('still uses the user\'s own rule for such a name', () => {
        const r = parseSchwabCsv(csv('constructor'), { constructor: 'other' } as never);
        expect(r.ok && r.rows[0]).toMatchObject({ kind: 'cash_flow', type: 'other' });
    });
});
