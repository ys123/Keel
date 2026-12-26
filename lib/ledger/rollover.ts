// Portfolio preferences. The opening balance is derived from the ledger, never
// written back as a deposit, order, or change to the confirmed monthly amount.
export const ROLLOVER_MODES = ['off', 'principal', 'all'] as const;
export type RolloverMode = typeof ROLLOVER_MODES[number];
export const isRolloverMode = (value: unknown): value is RolloverMode =>
    (ROLLOVER_MODES as readonly unknown[]).includes(value);
export const rolloverMode = (value: unknown): RolloverMode => isRolloverMode(value) ? value : 'off';
export const validReserve = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 99_999_999_999;

export type OpeningCash = {
    start: string;
    principal: number;
    dividends: number;
    other: number;
};
