// Valuation input integrity for presentation (G6 C-26): the review numbers are computed in lib/review, which
// forward-fills the latest close it has and trusts the ledger's share counts. A stale price or a split whose
// corporate-action entry is missing therefore used to produce a silent conclusion (a two-week-old price still
// gave an XIRR; deleting the split entry flipped it from +12% to −43%). This pure check only *labels* those
// inputs so the page can show the marker next to the number; it changes no calculation.

import { addDays, isTradingDay } from '@/lib/nyse-calendar';
import { MAX_SESSIONS_BEHIND, sessionsBetween } from '@/lib/market/freshness';

export type ValuationNotes = {
    valuationDate: string;
    /** Held symbols valued on a close older than the freshness rule allows, with that close's date. */
    stale: { symbol: string; priceDate: string }[];
    /** Held symbols with no close at all. */
    missing: string[];
    /** Splits in the stored bars while the symbol was held, with no matching corporate-action ledger entry. */
    unverifiedSplits: { symbol: string; date: string; factor: number }[];
    /** The check itself failed (L6-13): the page must say so instead of presenting unlabelled conclusions. */
    checkFailed?: boolean;
};

const DAY = 86_400_000;
const daysApart = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY;

/** A broker's corporate-action entry can post a few days from the ex-date; within a week it counts as the
 *  same event. No entry at all (deleted, or never imported) is what must be flagged. */
export const SPLIT_MATCH_DAYS = 7;

/**
 * A ledger entry that records a share adjustment (split / corporate action), however it was booked (L6-13):
 * broker imports prefix the action with CA, but a manual or edited entry may just say "Stock Split" / 拆股,
 * or be a zero-cash quantity change with no recognisable label. Transfers are not splits.
 */
export function isShareAdjustmentEntry(e: {
    kind: string; symbol?: string | null; qty?: number | null; price?: number | null;
    amountCents: number; action?: string | null; description?: string | null;
}): boolean {
    if (e.kind !== 'fill' || !e.symbol) return false;
    const action = e.action ?? '';
    if (/^TRANSFER\b/i.test(action)) return false;
    if (/^CA\b/i.test(action)) return true;
    if (/\b(?:forward\s+|reverse\s+)?split\b|拆股|合股/i.test(`${action} ${e.description ?? ''}`)) return true;
    return e.amountCents === 0 && !!e.qty && !(e.price && e.price > 0);
}

export function valuationNotes(input: {
    valuationDate: string;
    held: readonly { symbol: string; priceDate: string | null; stale?: boolean }[];
    splits: readonly { symbol: string; date: string; factor: number }[];
    corporateActions: readonly { symbol: string; date: string }[];
}): ValuationNotes {
    // Stale is judged against the valuation date, not today (L6-13): a valuation struck last week on that
    // week's close is not stale just because the page is opened later. Same allowance as the order card:
    // more than MAX_SESSIONS_BEHIND sessions behind the last session on or before the valuation date.
    let expected = input.valuationDate;
    while (!isTradingDay(expected)) expected = addDays(expected, -1);
    const stale = input.held
        .filter((h) => h.priceDate !== null && sessionsBetween(h.priceDate, expected) > MAX_SESSIONS_BEHIND)
        .map((h) => ({ symbol: h.symbol, priceDate: h.priceDate! }))
        .sort((a, b) => a.symbol.localeCompare(b.symbol));
    const missing = input.held.filter((h) => h.priceDate === null).map((h) => h.symbol).sort();
    const unverifiedSplits = input.splits
        .filter((s) => s.factor !== 1 && s.date <= input.valuationDate &&
            !input.corporateActions.some((ca) => ca.symbol.toUpperCase() === s.symbol.toUpperCase() && daysApart(ca.date, s.date) <= SPLIT_MATCH_DAYS))
        .map((s) => ({ symbol: s.symbol, date: s.date, factor: s.factor }))
        .sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
    return { valuationDate: input.valuationDate, stale, missing, unverifiedSplits };
}

/** The notes for a check that could not run: labelled on the page, never silently dropped (L6-13). */
export const failedValuationNotes = (valuationDate: string): ValuationNotes =>
    ({ valuationDate, stale: [], missing: [], unverifiedSplits: [], checkFailed: true });

export const hasValuationNotes = (n: ValuationNotes | null | undefined): n is ValuationNotes =>
    !!n && (!!n.checkFailed || n.stale.length > 0 || n.missing.length > 0 || n.unverifiedSplits.length > 0);
