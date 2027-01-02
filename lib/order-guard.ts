// The order card's guards (R39; requirements §7.1, §15 #10; tightened 2027-01-02, G6 B4/B5): when the ledger or
// today's corporate actions can't be trusted for this order, the card still shows the trial numbers but gives
// nothing to copy and cannot be marked placed. Pure: the import date, today, the order's frozen total, the
// ledger's cash and the corporate-action state come in.
//
// Behaviour tightening (Yang, 2027-01-02): unknown cash used to be allowed ("never imported: the card still works
// from the typed amount") and an unconfirmed corporate action only warned far from the copy buttons. Both now
// block copying/marking until there is evidence: ledger cash (an import, or manual entries backed by a
// statement) for the money, and a verified or manually attested corporate-action check for the price.

/** The card hides its limit and quantity when the last Schwab CSV import is older than this. */
export const IMPORT_STALE_DAYS = 35;

/** Days between two YYYY-MM-DD dates. */
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export type ImportState = { state: 'never' | 'stale' | 'ok'; days: number | null };

/** 'never' (no CSV ever), 'stale' (more than 35 days), 'ok'. Cash evidence is judged separately, below. */
export function importState(lastImportDate: string | null, today: string): ImportState {
    if (!lastImportDate) return { state: 'never', days: null };
    const days = daysBetween(lastImportDate, today);
    return { state: days > IMPORT_STALE_DAYS ? 'stale' : 'ok', days };
}

/** The order's frozen total (limit × shares) is more than the ledger's cash. */
export const cashShort = (reservedCents: number, cashCents: number | null) => cashCents !== null && reservedCents > cashCents;

export type CardGate =
    | { kind: 'import_stale'; days: number }
    | { kind: 'cash_unknown'; reservedCents: number }
    | { kind: 'cash_short'; reservedCents: number; cashCents: number }
    | { kind: 'action_unknown'; reservedCents: number }
    | null;

/**
 * Whether the card may offer copy buttons and marking. Order matters for which reason is shown first: a stale
 * ledger makes its cash meaningless; unknown cash (no ledger evidence at all) comes before a shortfall; an
 * unverified corporate action is last because refreshing or attesting can clear it without touching the ledger.
 * `cashCents: null` means no cash evidence — typing a monthly amount is not evidence, and neither is a lone
 * manual entry: manual bookkeeping yields a number only behind a reconciled statement no older than
 * IMPORT_STALE_DAYS (B-10, judged in accountCash). Broker-imported rows are evidence on their own.
 */
export function cardGate(input: { importState: ImportState; reservedCents: number; cashCents: number | null; actionUnknown?: boolean }): CardGate {
    if (input.importState.state === 'stale') return { kind: 'import_stale', days: input.importState.days ?? 0 };
    if (input.cashCents === null) return { kind: 'cash_unknown', reservedCents: input.reservedCents };
    if (cashShort(input.reservedCents, input.cashCents)) return { kind: 'cash_short', reservedCents: input.reservedCents, cashCents: input.cashCents };
    if (input.actionUnknown) return { kind: 'action_unknown', reservedCents: input.reservedCents };
    return null;
}
