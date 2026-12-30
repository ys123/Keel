import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import { CASH_FLOW_TYPES, type CashFlowRow, type FillRow, type LedgerAccount } from '@/lib/ledger/types';

// The ledger (requirements §8.1). Holdings and cash are derived from these rows on every read, never stored.
// Money is integer cents. sourceRef makes an import idempotent: a row already in the ledger is skipped.
// Collections are prefixed ledger_ in the app's database, so one mongodump backs up everything.

type Owned<T> = Omit<T, 'kind'> & { userId: string; createdAt: Date; updatedAt: Date; importId?: string; note?: string };
export type IFill = Owned<FillRow> & {
    reviewedTrade?: { status: 'retained' | 'superseded'; statement: string; replacement?: string; at: Date };
};
export type ICashFlow = Owned<CashFlowRow>;

const common = {
    userId: { type: String, required: true, index: true },
    // R60: a Portfolio id of the user (was the enum 'schwab' | 'ibkr'; those two ids are kept)
    account: { type: String, required: true, match: /^[A-Za-z0-9_-]{1,32}$/ },
    postedDate: { type: String, required: true },
    effectiveDate: { type: String, required: true },
    amountCents: { type: Number, required: true, validate: Number.isSafeInteger },
    action: { type: String, default: '' },
    description: { type: String, default: '' },
    sourceRef: { type: String, required: true },
    source: { type: String, enum: ['schwab_csv', 'ibkr_flex', 'manual'], required: true },
    importId: { type: String },
    note: { type: String },
};

const FillSchema = new Schema<IFill>({
    ...common,
    symbol: { type: String, required: true },
    qty: { type: Number, required: true },
    price: { type: Number, required: true },
    reviewedTrade: { type: new Schema({
        status: { type: String, enum: ['retained', 'superseded'], required: true },
        statement: { type: String, required: true }, at: { type: Date, required: true }, replacement: String,
    }, { _id: false }), default: undefined },
    brokerOrderId: String,
    executionTime: { type: String, match: /^\d{12}$/ },
    feesCents: { type: Number, default: 0, validate: Number.isSafeInteger },
    reinvestment: { type: Boolean },
}, { timestamps: true, collection: 'ledger_fills' });
FillSchema.index({ userId: 1, sourceRef: 1 }, { unique: true });
FillSchema.index({ userId: 1, account: 1, effectiveDate: 1 });

const CashFlowSchema = new Schema<ICashFlow>({
    ...common,
    type: { type: String, enum: [...CASH_FLOW_TYPES], required: true },
    symbol: { type: String, default: '' },
}, { timestamps: true, collection: 'ledger_cash_flows' });
CashFlowSchema.index({ userId: 1, sourceRef: 1 }, { unique: true });
CashFlowSchema.index({ userId: 1, account: 1, effectiveDate: 1 });
CashFlowSchema.index({ userId: 1, account: 1, postedDate: 1 });

// One row per import: when, which file, and what it added. The Profile card shows the latest.
export interface ILedgerImport {
    state?: 'pending' | 'complete' | 'failed' | 'recovered';
    through?: string;
    requiredTradeRef?: string;
    rowsSha256?: string;
    accountScopeDigest?: string;
    reclassified?: number;
    review?: { scope: string; amountThrough?: string; keys: string[]; excluded: string[]; prefix?: number };
    creditReview?: string;
    creditDecisions?: { incoming: string; prior: string; choice: 'same' | 'distinct' }[];
    reviewedAt?: Date;
    matchedProofs?: string[];
    settlementChanges?: { sourceRef: string; from: string; to: string }[];
    userId: string; account: LedgerAccount; source: 'schwab_csv' | 'ibkr_flex'; fileName: string; fileSha256: string;
    added: number; skipped: number; warnings: string[]; createdAt: Date;
}
const ImportSchema = new Schema<ILedgerImport>({
    state: { type: String, enum: ['pending', 'complete', 'failed', 'recovered'] },
    through: String,
    requiredTradeRef: String,
    rowsSha256: String,
    accountScopeDigest: String,
    reclassified: Number,
    review: { type: new Schema({ scope: String, amountThrough: String, keys: [String], excluded: [String], prefix: Number }, { _id: false }), default: undefined },
    creditReview: String,
    creditDecisions: { type: [{ incoming: String, prior: String, choice: String, _id: false }], default: undefined },
    reviewedAt: Date,
    matchedProofs: { type: [String], default: undefined },
    settlementChanges: { type: [{ sourceRef: String, from: String, to: String, _id: false }], default: undefined },
    userId: { type: String, required: true, index: true },
    // Rows written before R10 have no account: they were all Schwab CSV imports (see legacyImportFilter)
    account: { type: String, match: /^[A-Za-z0-9_-]{1,32}$/ },
    source: { type: String, enum: ['schwab_csv', 'ibkr_flex'], required: true },
    fileName: { type: String, default: '' },
    fileSha256: { type: String, required: true },
    added: { type: Number, required: true },
    skipped: { type: Number, required: true },
    warnings: { type: [String], default: [] },
}, { timestamps: { createdAt: true, updatedAt: false }, collection: 'ledger_imports' });

// What the broker shows on a date: shares per symbol and cash. The ledger is reconciled against the latest one.
export interface ILedgerStatement {
    userId: string; account: LedgerAccount; source?: 'manual' | 'ibkr_flex'; asOf: string; positions: { symbol: string; qty: number; markPrice?: number }[]; cashCents: number | null; settledCashCents?: number; positionsComplete?: boolean; reviewScope?: string; receivedAt?: Date; createdAt: Date;
}
const StatementSchema = new Schema<ILedgerStatement>({
    userId: { type: String, required: true, index: true },
    account: { type: String, required: true, match: /^[A-Za-z0-9_-]{1,32}$/ },
    source: { type: String, enum: ['manual', 'ibkr_flex'], default: 'manual' },
    asOf: { type: String, required: true },
    positions: { type: [{ symbol: String, qty: Number, markPrice: Number, _id: false }], default: [] },
    cashCents: { type: Number, validate: (n: number | null) => n === null || Number.isSafeInteger(n) },
    settledCashCents: { type: Number, validate: Number.isSafeInteger },
    positionsComplete: Boolean,
    reviewScope: String,
    receivedAt: Date,
}, { timestamps: { createdAt: true, updatedAt: false }, collection: 'ledger_statements' });

// The user's own classification of a Schwab Action, or of an IBKR Cash Transactions type (stored as "ibkr:<type>"),
// that the importer doesn't know.
export interface ILedgerActionRule { userId: string; action: string; type: (typeof CASH_FLOW_TYPES)[number] | 'buy' | 'sell' | 'share_adjustment' }
const ActionRuleSchema = new Schema<ILedgerActionRule>({
    userId: { type: String, required: true },
    action: { type: String, required: true },
    type: { type: String, enum: [...CASH_FLOW_TYPES, 'buy', 'sell', 'share_adjustment'], required: true },
}, { timestamps: true, collection: 'ledger_action_rules' });
ActionRuleSchema.index({ userId: 1, action: 1 }, { unique: true });

const compiled = <T>(name: string, schema: Schema<T>): Model<T> => (models?.[name] as Model<T>) || model<T>(name, schema);
const Fill = compiled('LedgerFill', FillSchema);
const CashFlow = compiled('LedgerCashFlow', CashFlowSchema);
const Import = compiled('LedgerImport', ImportSchema);
const Statement = compiled('LedgerStatement', StatementSchema);
const ActionRule = compiled('LedgerActionRule', ActionRuleSchema);

export const fillModel = (db: DbHandle) => modelOn(db, 'LedgerFill', FillSchema, Fill);
export const cashFlowModel = (db: DbHandle) => modelOn(db, 'LedgerCashFlow', CashFlowSchema, CashFlow);
export const ledgerImportModel = (db: DbHandle) => modelOn(db, 'LedgerImport', ImportSchema, Import);
export const ledgerStatementModel = (db: DbHandle) => modelOn(db, 'LedgerStatement', StatementSchema, Statement);
export const actionRuleModel = (db: DbHandle) => modelOn(db, 'LedgerActionRule', ActionRuleSchema, ActionRule);
