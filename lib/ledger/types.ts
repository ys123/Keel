export const CASH_FLOW_TYPES = ['deposit', 'distribution', 'other'] as const;
export type CashFlowType = (typeof CASH_FLOW_TYPES)[number];
export const isCashFlowType = (v: unknown): v is CashFlowType => CASH_FLOW_TYPES.includes(v as CashFlowType);

// R60: a ledger row's account is the id of one of the user's Portfolios (lib/portfolio.ts); the two accounts every
// ledger had before keep their ids, so no row changed. Whether the id exists for the user is checked where rows are
// written (manual entries, imports, statements).
export type LedgerAccount = string;
export { PORTFOLIO_ID_RE } from '@/lib/portfolio-rules';
import { PORTFOLIO_ID_RE } from '@/lib/portfolio-rules';
export const isLedgerAccount = (v: unknown): v is LedgerAccount => typeof v === 'string' && PORTFOLIO_ID_RE.test(v);

export type EntrySource = 'schwab_csv' | 'ibkr_flex' | 'manual';

// Dates are exchange-local YYYY-MM-DD. postedDate is when the broker booked it, effectiveDate the "as of" date
// (the same unless the CSV says "as of"); XIRR later uses effectiveDate.
export type FillRow = {
    unsettled?: boolean;
    kind: 'fill';
    account: LedgerAccount;
    postedDate: string;
    effectiveDate: string;
    symbol: string;
    qty: number;          // negative for a sell
    price: number;
    brokerOrderId?: string;
    executionTime?: string; // exchange-local HHmmss + six fractional digits
    feesCents: number;
    taxesCents?: number; // IBKR trade tax inside amountCents, stored so the contradiction scan can explain the net (B-1)
    reinvestment?: boolean; // explicitly dividend-funded; absent on ordinary/legacy fills
    amountCents: number;  // the cash effect, as the broker states it (negative for a buy)
    action: string;
    description: string;
    sourceRef: string;
    source: EntrySource;
};

export type CashFlowRow = {
    kind: 'cash_flow';
    account: LedgerAccount;
    postedDate: string;
    effectiveDate: string;
    type: CashFlowType;
    symbol: string;       // the ETF a distribution came from; '' otherwise
    amountCents: number;
    action: string;
    description: string;
    sourceRef: string;
    source: EntrySource;
};

export type LedgerRow = FillRow | CashFlowRow;
