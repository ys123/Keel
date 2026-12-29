// Schwab History → Export CSV (requirements §8.2). Each row's Amount is that row's effect on cash, so
// cash = Σ Amount, and holdings = Σ Buy/Sell quantities. An Action we have not seen stops the whole import until
// the user says what it is: nothing is guessed.

import { createHash } from 'node:crypto';
import { parseCsv } from '@/lib/ledger/csv';
import { parseCents, parsePrice, parseQty, productCents } from '@/lib/ledger/money';
import { SCHWAB_REINVEST_DIVIDEND, SCHWAB_REINVEST_SHARES } from '@/lib/ledger/reinvestment';
import type { CashFlowType, LedgerRow } from '@/lib/ledger/types';

export const SCHWAB_COLUMNS = ['Date', 'Action', 'Symbol', 'Description', 'Quantity', 'Price', 'Fees & Comm', 'Amount'] as const;
type Column = (typeof SCHWAB_COLUMNS)[number];

export const KNOWN_ACTIONS: ActionRules = {
    'Buy': 'buy',
    'Sell': 'sell',
    'Stock Dividend': 'share_adjustment',
    'MoneyLink Transfer': 'deposit',
    'Wire Received': 'deposit',
    'Non-Qualified Div': 'distribution',
    [SCHWAB_REINVEST_DIVIDEND]: 'distribution',
    [SCHWAB_REINVEST_SHARES]: 'buy',
    'NRA Tax Adj': 'other',
};

export type ActionRules = Record<string, CashFlowType | 'buy' | 'sell' | 'share_adjustment'>; // the user's own classifications for other Actions

export type SchwabParseResult =
    | { ok: true; rows: LedgerRow[]; skippedLines: number; warnings: string[]; amountConflicts?: { line: number; problem: string }[] }
    | { ok: false; reason: 'no-header' }
    | { ok: false; reason: 'unknown-actions'; invalidLines: number[]; unknown: { action: string; count: number; example: string }[] }
    | { ok: false; reason: 'bad-rows'; problems: { line: number; problem: string }[] };

const toIso = (mdY: string) => {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(mdY.trim());
    const date = m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null;
    const day = new Date(date + 'T00:00:00Z');
    return date && Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date ? date : null;
};

// "11/10/2026" or "11/10/2026 as of 11/09/2026" -> posted and effective dates
export function parseSchwabDate(raw: string): { postedDate: string; effectiveDate: string } | null {
    const [posted, asOf, extra] = raw.split(/\s+as\s+of\s+/i);
    if (extra !== undefined) return null;
    const postedDate = toIso(posted ?? '');
    if (!postedDate) return null;
    if (asOf === undefined) return { postedDate, effectiveDate: postedDate };
    const effectiveDate = toIso(asOf);
    return effectiveDate ? { postedDate, effectiveDate } : null;
}

const norm = (s: string) => s.trim().toLowerCase();

export function parseSchwabCsv(text: string, rules: ActionRules = {}): SchwabParseResult {
    const table = parseCsv(text);
    const headerAt = table.findIndex((r) => SCHWAB_COLUMNS.every((c) => r.some((cell) => norm(cell) === norm(c))));
    if (headerAt < 0) return { ok: false, reason: 'no-header' };
    const header = table[headerAt].map(norm);
    const col = (r: string[], c: Column) => (r[header.indexOf(norm(c))] ?? '').trim();

    const rows: LedgerRow[] = [];
    const warnings: string[] = [];
    const amountConflicts: { line: number; problem: string }[] = [];
    const problems: { line: number; problem: string }[] = [];
    const unclassified: number[] = [];
    const unknown = new Map<string, { count: number; example: string }>();
    const seen = new Map<string, number>();
    let skippedLines = headerAt; // title lines above the header

    table.slice(headerAt + 1).forEach((r, i) => {
        const line = headerAt + i + 2;
        const dates = parseSchwabDate(col(r, 'Date'));
        if (!dates) {
            if (col(r, 'Action') || col(r, 'Symbol') || col(r, 'Quantity')) problems.push({ line, problem: 'Invalid transaction date' });
            else skippedLines++;
            return;
        } // notes and "Transactions Total" lines
        const action = col(r, 'Action');
        // Own keys only: an Action named "constructor" or "toString" must not resolve to Object.prototype
        const kind = Object.hasOwn(KNOWN_ACTIONS, action) ? KNOWN_ACTIONS[action]
            : Object.hasOwn(rules, action) ? rules[action] : undefined;
        if (!kind) {
            const u = unknown.get(action) ?? { count: 0, example: `${col(r, 'Date')} ${action} ${col(r, 'Symbol')} ${col(r, 'Amount')}`.trim() };
            u.count++;
            unclassified.push(line);
            unknown.set(action, u);
            return;
        }
        const amountCents = parseCents(col(r, 'Amount'));
        if (amountCents === null || !Number.isSafeInteger(amountCents)) { problems.push({ line, problem: `Amount "${col(r, 'Amount')}"` }); return; }

        // The same row twice in one file (two identical buys on one day) must stay two entries, and the same file
        // imported again must give the same refs: hash of the row plus how many times it has appeared so far.
        const fingerprint = [dates.postedDate, dates.effectiveDate, action, col(r, 'Symbol').toUpperCase(),
            col(r, 'Description'), parseQty(col(r, 'Quantity')), parsePrice(col(r, 'Price')),
            parseCents(col(r, 'Fees & Comm')) ?? 0, amountCents].join('\u001f');
        const n = (seen.get(fingerprint) ?? 0) + 1;
        seen.set(fingerprint, n);
        const sourceRef = `schwab:v2:${createHash('sha256').update(fingerprint).digest('hex').slice(0, 32)}#${n}`;
        const base = { account: 'schwab' as const, ...dates, action, description: col(r, 'Description'), sourceRef, source: 'schwab_csv' as const };

        if (kind === 'share_adjustment') {
            const qty = parseQty(col(r, 'Quantity'));
            const symbol = col(r, 'Symbol').toUpperCase();
            if (!symbol || !qty || !Number.isFinite(qty) || amountCents !== 0 || (col(r, 'Fees & Comm') && parseCents(col(r, 'Fees & Comm')) !== 0)) {
                problems.push({ line, problem: 'A share adjustment needs a quantity, a symbol and zero cash and fees' });
                return;
            }
            warnings.push('Line ' + line + ': shares recorded as a quantity adjustment, without cash.');
            rows.push({ kind: 'fill', ...base, action: 'CA ' + action, symbol, qty, price: 0, feesCents: 0, amountCents });
        } else if (kind === 'buy' || kind === 'sell') {
            const qty = parseQty(col(r, 'Quantity'));
            const price = parsePrice(col(r, 'Price'));
            const feesCents = parseCents(col(r, 'Fees & Comm')) ?? 0;
            const symbol = col(r, 'Symbol').toUpperCase();
            const reinvestment = action === SCHWAB_REINVEST_SHARES;
            if (!symbol || qty === null || !Number.isFinite(qty) || qty <= 0 || price === null || !Number.isFinite(price) || price <= 0 ||
                (kind === 'buy' ? amountCents >= 0 : amountCents <= 0) ||
                (col(r, 'Fees & Comm') && parseCents(col(r, 'Fees & Comm')) === null)) {
                problems.push({ line, problem: `${action} needs a symbol, a quantity and a price` });
                return;
            }
            const signed = kind === 'sell' ? -qty : qty;
            const expected = -productCents(signed, price) - Math.abs(feesCents);
            if (Math.abs(expected - amountCents) > 1) {
                amountConflicts.push({ line, problem: 'Check quantity, price, fees and Amount against the broker record' });
                warnings.push(`Line ${line}: ${qty} × ${price} does not match Amount ${col(r, 'Amount')}; Amount is used for cash`);
            }
            rows.push({ kind: 'fill', ...base, symbol, qty: signed, price, feesCents: Math.abs(feesCents), amountCents, ...(reinvestment ? { reinvestment: true } : {}) });
        } else {
            if (col(r, 'Quantity') && parseQty(col(r, 'Quantity')) !== 0 && !Object.hasOwn(KNOWN_ACTIONS, action)) {
                problems.push({ line, problem: 'Quantity present. Choose buy, sell or share adjustment before importing.' });
                return;
            }
            if ((action === SCHWAB_REINVEST_DIVIDEND || /\bNRA\b|withholding|foreign tax/i.test(action)) && !col(r, 'Symbol')) { problems.push({ line, problem: `${action} needs a symbol` }); return; }
            rows.push({ kind: 'cash_flow', ...base, type: kind, symbol: col(r, 'Symbol').toUpperCase(), amountCents });
        }
    });

    if (unknown.size) {
        return { ok: false, reason: 'unknown-actions', invalidLines: [...unclassified, ...problems.map(p => p.line), ...amountConflicts.map(p => p.line)], unknown: [...unknown].map(([action, u]) => ({ action, ...u })) };
    }
    if (problems.length) return { ok: false, reason: 'bad-rows', problems: [...problems, ...amountConflicts] };
    return { ok: true, rows, skippedLines, warnings, ...(amountConflicts.length ? { amountConflicts } : {}) };
}
