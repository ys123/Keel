// Valuation input integrity for presentation (G6 C-26): the review numbers are computed in lib/review, which
// forward-fills the latest close it has and trusts the ledger's share counts. A stale price or a split whose
// corporate-action entry is missing therefore used to produce a silent conclusion (a two-week-old price still
// gave an XIRR; deleting the split entry flipped it from +12% to −43%). This pure check only *labels* those
// inputs so the page can show the marker next to the number; it changes no calculation.

export type ValuationNotes = {
    valuationDate: string;
    /** Held symbols valued on a close older than the freshness rule allows, with that close's date. */
    stale: { symbol: string; priceDate: string }[];
    /** Held symbols with no close at all. */
    missing: string[];
    /** Splits in the stored bars while the symbol was held, with no matching corporate-action ledger entry. */
    unverifiedSplits: { symbol: string; date: string; factor: number }[];
};

const DAY = 86_400_000;
const daysApart = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY;

/** A broker's corporate-action entry can post a few days from the ex-date; within a week it counts as the
 *  same event. No entry at all (deleted, or never imported) is what must be flagged. */
export const SPLIT_MATCH_DAYS = 7;

export function valuationNotes(input: {
    valuationDate: string;
    held: readonly { symbol: string; priceDate: string | null; stale: boolean }[];
    splits: readonly { symbol: string; date: string; factor: number }[];
    corporateActions: readonly { symbol: string; date: string }[];
}): ValuationNotes {
    const stale = input.held
        .filter((h) => h.priceDate !== null && h.stale)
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

export const hasValuationNotes = (n: ValuationNotes | null | undefined): n is ValuationNotes =>
    !!n && (n.stale.length > 0 || n.missing.length > 0 || n.unverifiedSplits.length > 0);
