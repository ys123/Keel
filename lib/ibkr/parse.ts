// Activity Flex Query XML → ledger rows (R10, requirements §8.3). Five sections are read:
//   Trades            → fills (tradeID), FX trades into USD → deposits
//   Cash Transactions → deposits, distributions, other (transactionID); an unknown type stops the whole batch
//   Open Positions    → the statement's share counts, for reconciliation
//   Cash Report       → the statement's USD ending cash
//   Corporate Actions → share changes (splits and the like) as zero-cost fills
//   Transfers         → cash moved in or out (a deposit row, signed), shares moved in or out (a fill at the transfer price,
//                       no cash); anything it can't book is a warning, never dropped silently (test report BUG-08)
// Only USD is booked. A deposit in another currency is skipped; when it is converted, the FX trade's USD amount is the
// deposit (requirements §8.3: book what arrived in dollars, not the SGD balance). The other way round, dollars sold for
// another currency leave the USD ledger: a negative deposit row (before 2026-12-16 only a warning, so the ledger kept
// cash IBKR no longer held, test report BUG-08).
// Field names follow IBKR's documented Flex attributes; dates may be yyyyMMdd or yyyy-MM-dd, with ";HHmmss" after.

import { isWithholding } from '@/lib/ledger/value';
import { flexDocument } from '@/lib/ibkr/document';
import { productCents, roundQty } from '@/lib/ledger/money';
import { hasDripCode } from '@/lib/ledger/reinvestment';
import { isCashFlowType, type CashFlowRow, type CashFlowType, type FillRow } from '@/lib/ledger/types';

export type FlexRow = FillRow | CashFlowRow;
export type FlexStatementSnapshot = { asOf: string; positions: Record<string, number>; cashCents: number | null; settledCashCents?: number; positionsComplete: boolean; marks: Record<string, number> };
export type IbkrRules = Record<string, CashFlowType>; // keyed "ibkr:<type>"

export type FlexParse =
    | { ok: true; rows: FlexRow[]; statement: FlexStatementSnapshot | null; warnings: string[]; accountIds: string[] }
    | { ok: false; reason: 'not-flex'; got: string }
    | { ok: false; reason: 'invalid-trade'; ref?: string }
    | { ok: false; reason: 'invalid-cash'; ref?: string; detail: Pick<CashFlowRow, 'effectiveDate' | 'symbol' | 'action' | 'amountCents'> }
    | { ok: false; reason: 'bad-reinvestment' }
    | { ok: false; reason: 'unknown-types'; unknown: { action: string; count: number; example: string }[] };

// requirements §8.3
const KNOWN_TYPES: Record<string, CashFlowType> = {
    'Deposits/Withdrawals': 'deposit',
    'Deposits & Withdrawals': 'deposit',
    'Dividends': 'distribution',
    'Payment In Lieu Of Dividends': 'distribution',
    'Withholding Tax': 'other',
    'Other Fees': 'other',
    'Broker Interest Received': 'other',
    'Broker Interest Paid': 'other',
};
export const ibkrRuleKey = (type: string) => `ibkr:${type}`;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
// A numeric reference outside Unicode (&#99999999;) is left as written instead of throwing and failing the batch
const codePoint = (e: string) => (e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
const decode = (s: string) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|\w+);/gi, (m, e: string) => {
    if (e[0] !== '#') return ENTITIES[e] ?? m;
    const cp = codePoint(e);
    return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
});

type Attrs = Record<string, string>;
// One attribute, double- or single-quoted. A quoted value may hold a '>' (XML allows it), so the tag's end is found
// by walking whole attributes, never by the first '>'.
const ATTR = `\\s+[\\w:.-]+\\s*=\\s*(?:"[^"]*"|'[^']*')`;

/** Every element named `name` (opening or self-closing), as its attributes. No DTD or entity expansion: plain text. */
export function elements(xml: string, name: string): Attrs[] {
    const out: Attrs[] = [];
    const re = new RegExp(`<${name}((?:${ATTR})*)\\s*\\/?>`, 'g');
    for (const m of xml.matchAll(re)) {
        const attrs: Attrs = Object.create(null);
        for (const a of (m[1] ?? '').matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decode(a[2] ?? a[3] ?? '');
        out.push(attrs);
    }
    return out;
}

/** yyyyMMdd or yyyy-MM-dd, optionally followed by ";HHmmss" or ", HH:mm:ss" → YYYY-MM-DD, or '' */
export function flexDate(raw: string | undefined): string {
    const s = String(raw ?? '').trim();
    const m = s.match(/^(\d{4})(\d{2})(\d{2})/) ?? s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return '';
    const iso = m[1] + '-' + m[2] + '-' + m[3];
    const date = new Date(iso + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : '';
}

export const num = (raw: string | undefined) => {
    if (!raw?.trim() || !/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?$|^[+-]?\.\d+$/.test(raw.trim())) return NaN;
    const n = Number(String(raw ?? '').replace(/,/g, ''));
    return Number.isFinite(n) ? n : NaN;
};
const cents = (n: number) => productCents(1, n);
const detailOk = (a: Attrs, allowed: string[]) => !a.levelOfDetail || allowed.includes(a.levelOfDetail.toUpperCase());

type StatementBlock = { attrs: Attrs; body: string };

/** Each <FlexStatement>…</FlexStatement> with its attributes; the whole file as one block when there are none. */
export function statementBlocks(xml: string): StatementBlock[] {
    const out: StatementBlock[] = [];
    const re = new RegExp(`<FlexStatement((?:${ATTR})*)\\s*>([\\s\\S]*?)<\\/FlexStatement>`, 'g');
    for (const m of xml.matchAll(re)) {
        const attrs: Attrs = {};
        for (const a of (m[1] ?? '').matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decode(a[2] ?? a[3] ?? '');
        out.push({ attrs, body: m[2] ?? '' });
    }
    return out.length ? out : [{ attrs: {}, body: xml }];
}

/** The period-end statement of each account: the latest toDate (a later one in the file wins a tie). */
export function latestStatements(xml: string): StatementBlock[] {
    const byAccount = new Map<string, StatementBlock>();
    for (const b of statementBlocks(xml)) {
        const key = b.attrs.accountId ?? '';
        const have = byAccount.get(key);
        if (!have || flexDate(b.attrs.toDate) >= flexDate(have.attrs.toDate)) byAccount.set(key, b);
    }
    return [...byAccount.values()];
}

/** What came back instead of a Flex Query XML, in a few words that carry no account number or amount (2026-12-17:
 *  "这不是 Activity Flex Query 的 XML" alone gave the user nothing to go on). */
export function describeNonFlex(text: unknown): string {
    if (typeof text !== 'string' || !text.trim()) return 'empty';
    const t = text.trim();
    if (/^<FlexQueryResponse[\s>]/.test(t) || /<FlexQueryResponse[\s>]/.test(t.slice(0, 500))) return 'xml-no-statement';
    const code = t.match(/<ErrorCode>\s*(\d+)\s*<\/ErrorCode>/i)?.[1];
    if (code) return `ibkr-${code}`;
    if (/^<!doctype html|^<html[\s>]/i.test(t)) return 'html';
    if (/^"?[A-Za-z][\w ]*"?,/.test(t) || /^"?(ClientAccountID|AccountId|Header)"?[,|]/i.test(t)) return 'csv';
    if (t.startsWith('<')) return `xml:${(t.match(/^<\??([\w:-]+)/)?.[1] ?? '?').slice(0, 30)}`;
    return 'text';
}

/** One record that was not booked, as the ledger lists it (12-17 test report, BUG-08): date · what · amount · why. */
export function note(date: string, what: string, amount: string | undefined, currency: string | undefined, why: string): string {
    const amt = amount !== undefined && amount !== '' ? ` · ${amount} ${currency || 'USD'}` : currency && currency !== 'USD' ? ` · ${currency}` : '';
    return `${date ? `${date} · ` : ''}${what.replace(/\s+/g, ' ').trim()}${amt} · not booked: ${why}`;
}

export function parseFlexXml(xml: string, rules: IbkrRules = {}): FlexParse {
    if (typeof xml !== 'string' || !/<FlexQueryResponse[\s>]/.test(xml) || !/<FlexStatement[\s>]/.test(xml)) return { ok: false, reason: 'not-flex', got: describeNonFlex(xml) };
    const document = flexDocument(xml);
    if (!document) return { ok: false, reason: 'not-flex', got: 'incomplete-xml' };
    xml = document;
    if (!/<(?:Trades?|CashTransactions?|Transfers?|CorporateActions?|CashReport|OpenPositions)[\s>/]/.test(xml)) {
        return { ok: false, reason: 'not-flex', got: 'missing-sections' };
    }
    const rows: FlexRow[] = [];
    const warnings: string[] = [];
    const unknown = new Map<string, { count: number; example: string }>();
    const statements = elements(xml, 'FlexStatement');
    const accountIds = [...new Set(statements.map((s) => s.accountId).filter(Boolean))];

    // ---- Trades ----
    const trades = elements(xml, 'Trade');
    if (trades.some(t => t.buySell?.trim().toUpperCase() === 'BUY' && t.assetCategory !== 'CASH' &&
        detailOk(t, ['EXECUTION']) && (t.currency ?? 'USD') === 'USD' &&
        t.notes == null && t.code == null && t.codes == null)) {
        warnings.push('Trades omit Notes/Codes. Check reinvestments and include this field in the Flex export.');
    }
    for (const t of trades) {
        if (!detailOk(t, ['EXECUTION'])) continue;
        const id = t.tradeID?.trim() || t.transactionID?.trim();
        const date = flexDate(t.tradeDate || t.dateTime);
        const drip = hasDripCode(t.notes, t.code, t.codes) && (t.currency ?? 'USD') === 'USD' && t.assetCategory !== 'CASH';
        if (drip && (!id || !date)) return { ok: false, reason: 'bad-reinvestment' };
        if ((!id || !date) && ((t.currency ?? 'USD') === 'USD' || t.assetCategory === 'CASH')) {
            return { ok: false, reason: 'invalid-trade', ref: id ? 'ibkr:trade:' + id : undefined };
        }
        if (!id || !date) { warnings.push(note(date, `Trade ${t.symbol ?? '?'} ${t.quantity ?? ''}`, t.netCash ?? t.proceeds, t.currency, 'no tradeID or date')); continue; }
        const qty = num(t.quantity);
        const price = num(t.tradePrice);
        if (drip && (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price <= 0 || !String(t.symbol ?? '').trim() || (t.buySell ?? '').toUpperCase().startsWith('SELL'))) return { ok: false, reason: 'bad-reinvestment' };
        if (t.assetCategory === 'CASH') {
            const pair = t.symbol?.toUpperCase() ?? '';
            const side = t.buySell?.trim().toUpperCase();
            const proceeds = num(t.proceeds);
            // USD as base is already denominated in signed dollars. The
            // optional quote leg can be absent if direction and price agree.
            const signedBase = pair.startsWith('USD.') && !!side && price > 0 && !t.proceeds?.trim();
            const conflictingQuote = !Number.isFinite(proceeds) || !proceeds || Math.sign(qty) === Math.sign(proceeds);
            if (!/^[A-Z]{3}\.[A-Z]{3}$/.test(pair) || pair.slice(0, 3) === pair.slice(4) ||
                (t.currency && t.currency !== pair.slice(4)) || !Number.isFinite(qty) || !qty ||
                (!signedBase && conflictingQuote) ||
                (side && side !== (qty > 0 ? 'BUY' : 'SELL')) ||
                (t.tradePrice?.trim() && !(price > 0)) || (t.settleDateTarget?.trim() && !flexDate(t.settleDateTarget))) {
                return { ok: false, reason: 'invalid-trade', ref: 'ibkr:trade:' + id };
            }
            // FX: buying USD with another currency is money arriving in dollars
            const [base, quote] = pair.split('.');
            const usd = base === 'USD' ? qty : quote === 'USD' ? num(t.proceeds) : NaN;
            // Flex Proceeds is already signed in quote currency.
            if ((base === 'USD' || quote === 'USD') && (!Number.isFinite(usd) || usd === 0 ||
                (t.ibCommission?.trim() && !Number.isFinite(num(t.ibCommission))))) {
                return { ok: false, reason: 'invalid-trade', ref: id ? 'ibkr:trade:' + id : undefined };
            }
            if (Number.isFinite(usd) && usd !== 0 && (base === 'USD' || quote === 'USD')) {
                rows.push({
                    kind: 'cash_flow', account: 'ibkr', postedDate: flexDate(t.settleDateTarget) || date, effectiveDate: date, type: 'deposit',
                    symbol: '', amountCents: cents(usd), action: usd > 0 ? 'FX' : 'FX OUT', description: `${t.symbol} @ ${t.tradePrice}`,
                    sourceRef: `ibkr:trade:${id}`, source: 'ibkr_flex',
                });
            } else warnings.push(note(date, `FX trade ${t.symbol} ${t.quantity}`, t.proceeds, String(t.symbol ?? '').split('.')[1], 'no USD bought or sold'));
            // 12-17 test report (BUG-08): IBKR charges each conversion a commission (usually USD 2), outside the
            // traded amount. It was never booked, so the ledger kept a few dollars IBKR no longer held.
            const fxFee = num(t.ibCommission);
            if (Number.isFinite(fxFee) && fxFee !== 0) {
                const feeCcy = t.ibCommissionCurrency || 'USD';
                if (feeCcy === 'USD') {
                    rows.push({
                        kind: 'cash_flow', account: 'ibkr', postedDate: flexDate(t.settleDateTarget) || date, effectiveDate: date, type: 'other',
                        symbol: '', amountCents: -Math.abs(cents(fxFee)), action: 'FX FEE', description: `Commission on ${t.symbol} ${t.quantity}`,
                        sourceRef: `ibkr:trade:${id}:fee`, source: 'ibkr_flex',
                    });
                } else warnings.push(note(date, `FX commission on ${t.symbol}`, t.ibCommission, feeCcy, 'only USD is booked'));
            }
            continue;
        }
        if ((t.currency ?? 'USD') !== 'USD') { warnings.push(note(date, `Trade ${t.buySell ?? ''} ${t.symbol ?? '?'} ${t.quantity ?? ''}`, t.netCash, t.currency, 'only USD is booked')); continue; }
        if (!Number.isFinite(qty) || qty === 0 || !Number.isFinite(price)) {
            return { ok: false, reason: 'invalid-trade', ref: id ? 'ibkr:trade:' + id : undefined };
        }
        const side = t.buySell?.trim().toUpperCase();
        if ((side !== 'BUY' && side !== 'SELL') || (side === 'BUY' && qty < 0) ||
            (t.settleDateTarget?.trim() && !flexDate(t.settleDateTarget))) {
            return { ok: false, reason: 'invalid-trade', ref: 'ibkr:trade:' + id };
        }
        const signed = side === 'SELL' ? -Math.abs(qty) : Math.abs(qty);
        const commission = num(t.ibCommission);
        const reinvestment = drip;
        const netCash = num(t.netCash);
        const feesCents = Number.isFinite(commission) ? Math.abs(cents(commission)) : 0;
        const amountCents = Number.isFinite(netCash) ? cents(netCash) : -productCents(signed, price) - feesCents;
        if (!reinvestment && ((t.ibCommission?.trim() && !Number.isFinite(commission)) || !Number.isSafeInteger(amountCents) || (signed > 0 ? amountCents >= 0 : amountCents <= 0)
            || price <= 0 || !t.symbol?.trim() || (t.netCash?.trim() && !Number.isFinite(netCash))
            || (!Number.isFinite(netCash) && !Number.isFinite(commission)))) {
            return { ok: false, reason: 'invalid-trade', ref: id ? 'ibkr:trade:' + id : undefined };
        }
        // A malformed dividend-funded execution cannot simply be dropped while importing its cash credit.
        if (reinvestment && ((t.ibCommission?.trim() && !Number.isFinite(commission)) || (t.netCash?.trim() && !Number.isFinite(netCash)) || !Number.isSafeInteger(amountCents) || amountCents >= 0)) {
            return { ok: false, reason: 'bad-reinvestment' };
        }
        // Compare USD cash only when the fee is comparable. Some brokers
        // report additional charges, so preserve the supplied cash and flag it.
        const taxes = t.taxes?.trim() ? num(t.taxes) : 0;
        const comparable = [t.ibCommissionCurrency, t.taxesCurrency, t.taxCurrency].every(c => !c || c === 'USD');
        // Store a comparable USD tax on the fill (B-1): the contradiction scan
        // rechecks qty x price against the net later, and a tax larger than
        // the tolerance band must not read as a contradiction there. A
        // non-USD tax is not stored; the warning below already flags it.
        const taxesCents = comparable && Number.isFinite(taxes) ? Math.abs(cents(taxes)) : 0;
        if (Number.isFinite(netCash) && comparable && Number.isFinite(taxes)) {
            const expected = -productCents(signed, price) - feesCents - Math.abs(cents(taxes));
            const gap = Math.abs(amountCents - expected);
            if (!Number.isSafeInteger(expected) || gap > Math.max(100, Math.abs(expected) * 0.01)) {
                return { ok: false, reason: 'invalid-trade', ref: 'ibkr:trade:' + id };
            }
            if (gap > 1) warnings.push('Check USD netCash against quantity, price and fees on ' + date + '.');
        } else if (!comparable || !Number.isFinite(taxes)) {
            warnings.push('Check trade taxes or non-USD charges on ' + date + '.');
        }
        const time = (t.tradeTime || t.dateTime?.split(/[;, ]+/)[1] || '').match(/^([01]\d|2[0-3]):?([0-5]\d):?([0-5]\d)(?:\.(\d{1,6}))?$/);
        const executionTime = time && time[1] + time[2] + time[3] + (time[4] || '').padEnd(6, '0');
        rows.push({
            kind: 'fill', account: 'ibkr', postedDate: flexDate(t.settleDateTarget) || date, effectiveDate: date,
            ...(executionTime && { executionTime }),
            symbol: String(t.symbol ?? '').trim().toUpperCase(), qty: signed, price, feesCents, ...(taxesCents ? { taxesCents } : {}),
            amountCents,
            ...(t.ibOrderID?.trim() && t.ibOrderID !== '0' ? { brokerOrderId: t.ibOrderID } : {}),
            action: signed > 0 ? 'BUY' : 'SELL', description: t.description ?? '',
            ...(reinvestment ? { reinvestment: true } : {}),
            sourceRef: `ibkr:trade:${id}`, source: 'ibkr_flex',
        });
    }

    // ---- Cash Transactions ----
    for (const c of elements(xml, 'CashTransaction')) {
        if (!detailOk(c, ['DETAIL'])) continue;
        const type = String(c.type ?? '').trim();
        const id = c.transactionID?.trim();
        const date = flexDate(c.dateTime || c.reportDate || c.settleDate);
        const amount = num(c.amount);
        const symbol = String(c.symbol ?? '').trim().toUpperCase();
        // SUMMARY rows were filtered above. Never discard a USD detail and
        // then refresh the portfolio's spending authority without that debit.
        if ((c.currency ?? 'USD') === 'USD' && (!id || !date || !Number.isSafeInteger(cents(amount)) ||
            (c.settleDate?.trim() && !flexDate(c.settleDate)))) {
            return { ok: false, reason: 'invalid-cash', ref: id ? 'ibkr:cash:' + id : undefined,
                detail: { effectiveDate: date, symbol, action: type, amountCents: cents(amount) } };
        }
        const known = KNOWN_TYPES[type] ?? rules[ibkrRuleKey(type)];
        if (!known || !isCashFlowType(known)) {
            const u = unknown.get(type) ?? { count: 0, example: c.description ?? '' };
            u.count++;
            unknown.set(type, u);
            continue;
        }
        const what = `${type}${c.symbol ? ` ${c.symbol}` : ''}`;
        if ((c.currency ?? 'USD') !== 'USD') { warnings.push(note(date, what, c.amount, c.currency, 'only USD is booked')); continue; }
        if (!symbol && isWithholding(type)) warnings.push('Withholding has no symbol on ' + date + '. Included in account totals only.');
        rows.push({
            kind: 'cash_flow', account: 'ibkr', postedDate: flexDate(c.settleDate) || date, effectiveDate: date, type: known,
            symbol, // withholding is tied to its ETF or stock, like a distribution
            amountCents: cents(amount), action: type, description: c.description ?? '',
            sourceRef: `ibkr:cash:${id}`, source: 'ibkr_flex',
        });
    }
    if (unknown.size) {
        return { ok: false, reason: 'unknown-types', unknown: [...unknown].map(([action, u]) => ({ action, count: u.count, example: u.example.slice(0, 120) })) };
    }

    // ---- Corporate Actions ----
    const movements = new Map(rows.filter(r => r.kind === 'cash_flow').map(r => [r.sourceRef, r]));
    for (const a of elements(xml, 'CorporateAction')) {
        if (!detailOk(a, ['DETAIL'])) continue;
        const id = a.transactionID?.trim() || a.actionID?.trim();
        const qty = num(a.quantity);
        const date = flexDate(a.reportDate || a.dateTime);
        // Zero shares may still carry cash. Do not invent a second credit
        // based on date/amount alone. Look for the broker's matching cash ID.
        const proceeds = [a.proceeds?.trim(), a.amount?.trim()].find(value => value && num(value) !== 0);
        if (qty === 0 && proceeds) {
            const symbol = a.symbol?.trim().toUpperCase() ?? '';
            const amountCents = cents(num(proceeds));
            const ref = id ? 'ibkr:cash:' + id : undefined;
            const cash = ref && movements.get(ref);
            const usd = (a.currency ?? 'USD') === 'USD';
            if (usd && cash && cash.amountCents === amountCents && cash.effectiveDate === date &&
                (!cash.symbol || !symbol || cash.symbol === symbol)) continue;
            if (usd && (cash || !Number.isSafeInteger(amountCents) || amountCents < 0)) {
                return { ok: false, reason: 'invalid-cash', ref, detail: { effectiveDate: date, symbol, action: a.type ?? '', amountCents } };
            }
            warnings.push(note(date, `Corporate action ${a.type ?? ''} ${symbol}`, proceeds, a.currency,
                usd ? 'cash only, verify against Cash Transactions before booking' : 'only USD is booked'));
            continue;
        }
        // 12-17 test report (BUG-08): a corporate action that can't be booked was skipped silently; now it is listed
        if ((a.currency ?? 'USD') === 'USD' && proceeds &&
            (!Number.isFinite(num(proceeds)) || (num(proceeds) < 0 && (!id || !date || !Number.isFinite(qty))))) {
            return { ok: false, reason: 'invalid-trade', ref: id ? 'ibkr:ca:' + id : undefined };
        }
        if (!id || !date || !Number.isFinite(qty) || qty === 0) {
            if (qty !== 0) warnings.push(note(date, `Corporate action ${a.type ?? ''} ${a.symbol ?? '?'} ${a.quantity ?? ''}`, a.proceeds ?? a.amount, a.currency, !id || !date ? 'no transactionID or date' : 'no quantity'));
            continue;
        }
        if ((a.currency ?? 'USD') !== 'USD' && Number(a.proceeds ?? a.amount ?? 0) !== 0) warnings.push(note(date, `Corporate action ${a.type ?? ''} ${a.symbol ?? '?'}`, a.proceeds ?? a.amount, a.currency, 'shares booked, the cash in another currency is not'));
        const amount = (a.currency ?? 'USD') === 'USD' ? num(proceeds) : NaN;
        rows.push({
            kind: 'fill', account: 'ibkr', postedDate: date, effectiveDate: date, symbol: String(a.symbol ?? '').trim().toUpperCase(),
            qty, price: 0, feesCents: 0, amountCents: Number.isFinite(amount) ? cents(amount) : 0,
            action: `CA ${a.type ?? ''}`.trim(), description: a.description ?? '',
            sourceRef: `ibkr:ca:${id}`, source: 'ibkr_flex',
        });
    }

    // A split is effective before that session's executions. Do not silently
    // infer the ordering of an unidentified share change and a same-day sale.
    const sales = new Set(rows.flatMap(r => r.kind === 'fill' && r.action === 'SELL' ? [r.effectiveDate + ':' + r.symbol] : []));
    for (const r of rows) {
        if (r.kind !== 'fill' || !/^CA\b/.test(r.action) || r.amountCents || !sales.has(r.effectiveDate + ':' + r.symbol)) continue;
        if (!/^CA (?:FS|RS|SPLIT|FORWARD SPLIT|REVERSE SPLIT)$/i.test(r.action)) {
            warnings.push(note(r.effectiveDate, r.action + ' ' + r.symbol, undefined, 'USD',
                'verify the effective order of the share change and sale before relying on cost basis'));
        }
    }

    // 12-17 test report (BUG-08): shares IBKR shows that the ledger never saw (0.0778 IBKR) come in by transfer or
    // corporate action; when the Flex Query leaves those sections out, nothing tells the user why. Say which are missing.
    const missing = (['Transfers', 'CorporateActions'] as const).filter((sec) => !new RegExp(`<${sec}[\\s>/]`).test(xml));
    if (missing.length) warnings.push(note('', `Flex Query sections ${missing.join(', ')}`, undefined, undefined, 'not in the query, so shares or cash moved that way are not seen; add them in IBKR → Flex Queries'));

    // ---- Transfers (internal, ACATS, …) ----
    for (const x of elements(xml, 'Transfer')) {
        if (!detailOk(x, ['DETAIL', 'TRANSFER'])) continue;
        const id = x.transactionID?.trim() || x.tradeID?.trim();
        const date = flexDate(x.date || x.reportDate || x.dateTime || x.settleDate);
        const out = String(x.direction ?? '').toUpperCase().startsWith('OUT');
        const label = `Transfer ${x.type ?? ''} ${x.direction ?? ''} ${x.symbol ?? ''} ${x.quantity ?? x.cashTransfer ?? ''}`.replace(/\s+/g, ' ').trim();
        const isCash = x.assetCategory === 'CASH' || !x.symbol || x.symbol === '--';
        const raw = num(isCash ? x.cashTransfer ?? x.amount ?? x.quantity : x.quantity);
        if ((x.currency ?? 'USD') === 'USD' && (!id || !date || !Number.isFinite(raw) || !raw ||
            (x.settleDate?.trim() && !flexDate(x.settleDate)))) {
            return { ok: false, reason: 'invalid-trade', ref: id ? 'ibkr:transfer:' + id : undefined };
        }
        if (!id || !date) { warnings.push(note(date, label, x.cashTransfer ?? x.amount, x.currency, 'no transactionID or date')); continue; }
        if ((x.currency ?? 'USD') !== 'USD') { warnings.push(note(date, label, x.cashTransfer ?? x.amount, x.currency, 'only USD is booked')); continue; }
        if (isCash) {
            const amount = out ? -Math.abs(raw) : raw;
            rows.push({
                kind: 'cash_flow', account: 'ibkr', postedDate: flexDate(x.settleDate) || date, effectiveDate: date, type: 'deposit', symbol: '',
                amountCents: cents(amount), action: `TRANSFER ${x.type ?? ''}`.trim(), description: x.description ?? label,
                sourceRef: `ibkr:transfer:${id}`, source: 'ibkr_flex',
            });
            continue;
        }
        const q = num(x.quantity);
        if (!Number.isFinite(q) || q === 0) { warnings.push(note(date, label, undefined, x.currency, 'no quantity')); continue; }
        const qty = out ? -Math.abs(q) : q;
        const price = num(x.transferPrice ?? x.price);
        rows.push({
            kind: 'fill', account: 'ibkr', postedDate: date, effectiveDate: date, symbol: String(x.symbol).trim().toUpperCase(),
            qty, price: Number.isFinite(price) && price > 0 ? price : 0, feesCents: 0, amountCents: 0,
            action: `TRANSFER ${x.type ?? ''}`.trim(), description: x.description ?? label,
            sourceRef: `ibkr:transfer:${id}`, source: 'ibkr_flex',
        });
    }

    // ---- Open Positions and Cash Report: what IBKR shows at the end of the period ----
    // A Flex file can hold several FlexStatements: one per account, and one per day when the query is broken out by day
    // (or a year's history). Each has its own Open Positions and Cash Report. Only the latest statement of each account
    // is the period end; adding them all up counted a position once per day held (12 shares held 131 days read 1,572)
    // and took the cash of the first day. Accounts are added together (one Portfolio per Flex connection).
    const ends = latestStatements(xml);
    const asOf = ends.map((e) => flexDate(e.attrs.toDate)).filter(Boolean).sort().at(-1) || rows.map((r) => r.effectiveDate).sort().at(-1) || '';
    const positions: Record<string, number> = {};
    const marks: Record<string, number> = {}; // R41: the statement's period-end price, checked against the stored close
    let cashSum = 0;
    let cashSeen = false;
    let settled = 0, settledCount = 0;
    let cashIncomplete = false;
    let hasSnapshot = false;
    let positionsComplete = true;
    for (const end of ends) {
        if (/<(?:CashReport|OpenPositions)[\s>/]/.test(end.body)) hasSnapshot = true;
        const allPositions = elements(end.body, 'OpenPosition');
        const summary = allPositions.filter(x => detailOk(x, ['SUMMARY']));
        if (!/<OpenPositions[\s>/]/.test(end.body) || (allPositions.length && !summary.length) ||
            (end.attrs.toDate && flexDate(end.attrs.toDate) !== asOf)) positionsComplete = false;
        else hasSnapshot = true;
        for (const p of summary) {
            const q = num(p.position);
            const sym = String(p.symbol ?? '').trim().toUpperCase();
            if (!sym || !Number.isFinite(q)) positionsComplete = false;
            if (sym && Number.isFinite(q) && q !== 0) positions[sym] = (positions[sym] ?? 0) + q;
            const m = num(p.markPrice);
            if (sym && Number.isFinite(m) && m > 0) marks[sym] = m;
        }
        // The USD row of the account's own currency summary; BASE_SUMMARY and other currencies are not dollars held
        const usd = elements(end.body, 'CashReportCurrency').filter((c) => c.currency === 'USD');
        const row = usd.find((c) => (c.levelOfDetail ?? '').toUpperCase() === 'CURRENCY') ?? usd[0];
        const ending = row ? num(row.endingCash) : NaN;
        if (usd.filter(c => (c.levelOfDetail ?? 'CURRENCY').toUpperCase() === 'CURRENCY').length > 1) {
            return { ok: false, reason: 'not-flex', got: 'ambiguous-cash' };
        }
        if (row?.endingSettledCash?.trim()) {
            const balance = num(row.endingSettledCash);
            if (!Number.isFinite(balance)) return { ok: false, reason: 'not-flex', got: 'invalid-settled-cash' };
            settled += balance;
            settledCount++;
        }
        if (!Number.isFinite(ending)) cashIncomplete = true;
        if (Number.isFinite(ending)) { cashSum += ending; cashSeen = true; hasSnapshot = true; }
    }
    for (const k of Object.keys(positions)) positions[k] = roundQty(positions[k]);
    if (cashSeen && !positionsComplete) warnings.push(note(asOf, 'Open Positions', undefined, undefined, 'incomplete position summary; reconciliation unavailable'));
    if (hasSnapshot && (!asOf || ends.some(e => e.attrs.toDate && flexDate(e.attrs.toDate) !== asOf) ||
        (settledCount && settledCount !== ends.length))) {
        return { ok: false, reason: 'not-flex', got: 'inconsistent-snapshot' };
    }
    const statement = asOf && hasSnapshot ? { asOf, positions, positionsComplete, marks,
        cashCents: cashSeen && !cashIncomplete ? cents(cashSum) : null,
        ...(settledCount && { settledCashCents: cents(settled) }),
    } : null;

    if (rows.some(r => !Number.isSafeInteger(r.amountCents)) ||
        (statement?.settledCashCents != null && !Number.isSafeInteger(statement.settledCashCents)) ||
        (statement?.cashCents != null && !Number.isSafeInteger(statement.cashCents))) {
        return { ok: false, reason: 'not-flex', got: 'amount outside supported range' };
    }
    return { ok: true, rows, statement, warnings, accountIds };
}
