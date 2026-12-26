// Broker-confirmed dividend-funded fills are real purchases, not new contributions or scheduled DCA fills.
// Never infer DRIP from fractional quantity, date proximity, or text in a security description.
export const REINVESTMENT_MODES = ['cash', 'drip', 'dca'] as const;
export type ReinvestmentMode = (typeof REINVESTMENT_MODES)[number];
export const isReinvestmentMode = (v: unknown): v is ReinvestmentMode => (REINVESTMENT_MODES as readonly unknown[]).includes(v);
export const reinvestmentMode = (v: unknown): ReinvestmentMode => isReinvestmentMode(v) ? v : 'cash';

export const SCHWAB_REINVEST_SHARES = 'Reinvest Shares';
export const SCHWAB_REINVEST_DIVIDEND = 'Reinvest Dividend';

/** IBKR Flex Trades Notes/Codes: R (Dividend Reinvestment), not RI (Recurring Investment), Re or Rb. */
export function hasDripCode(...codes: (string | undefined)[]): boolean {
    return codes.some(code => (code ?? '').split(/[;,\s]+/).includes('R'));
}

export type ReinvestmentTag = { reinvestment?: boolean };
export const isReinvestment = (f: ReinvestmentTag): boolean => f.reinvestment === true;

/** Ledger cash flows that may fund this cycle's DCA. Tax adjustments are signed; withdrawals and other cash debits
 * conservatively reduce the pool. Other positive credits, sales and fresh deposits must not inflate it.
 * The caller supplies the broker's posted date (actual cash received), not an estimated ex-date. */
export function dividendCashCredit(f: { type: string; symbol?: string; action?: string; amountCents: number }, mode: 'dca' | 'drip' = 'drip'): number {
    if (f.type === 'distribution') return f.amountCents;
    if (mode === 'dca' && f.amountCents < 0) return f.amountCents;
    return f.type === 'other' && !!f.symbol && /\bNRA\b|withholding|foreign tax/i.test(f.action ?? '') ? f.amountCents : 0;
}
