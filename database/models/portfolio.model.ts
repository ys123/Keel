import { ROLLOVER_MODES, type RolloverMode } from '@/lib/ledger/rollover';
import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import { REINVESTMENT_MODES, type ReinvestmentMode } from '@/lib/ledger/reinvestment';
import { PORTFOLIO_ROLES, PORTFOLIO_SOURCES, type PortfolioRole, type PortfolioSource } from '@/lib/portfolio-rules';

// R60: the user's own accounts. `id` is what the ledger rows' `account` holds: the two migrated ones keep 'ibkr' and
// 'schwab' (no ledger row changes), new ones get a random id. `source` is only how data comes in (an import format),
// `role` is how the system uses it (ETF plan, stocks, or a record only).
export interface IPortfolio {
    userId: string;
    id: string;
    name: string;
    source: PortfolioSource;
    role: PortfolioRole;
    currency: 'USD';
    reinvestmentMode?: ReinvestmentMode;
    rolloverMode?: RolloverMode;
    cashReserveCents?: number;
    order: number;
    archivedAt?: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

const PortfolioSchema = new Schema<IPortfolio>(
    {
        userId: { type: String, required: true },
        id: { type: String, required: true },
        name: { type: String, required: true, trim: true, maxlength: 40 },
        source: { type: String, enum: [...PORTFOLIO_SOURCES], required: true },
        role: { type: String, enum: [...PORTFOLIO_ROLES], required: true },
        currency: { type: String, enum: ['USD'], default: 'USD' },
        rolloverMode: { type: String, enum: [...ROLLOVER_MODES], default: 'off' },
        cashReserveCents: { type: Number, min: 0, max: 99_999_999_999, default: 0, validate: Number.isSafeInteger },
        reinvestmentMode: { type: String, enum: [...REINVESTMENT_MODES], default: 'cash' },
        order: { type: Number, default: 0 },
        archivedAt: { type: Date, default: null },
    },
    { timestamps: true, collection: 'portfolios', versionKey: false }
);
PortfolioSchema.index({ userId: 1, id: 1 }, { unique: true });

PortfolioSchema.index({ userId: 1, role: 1 }, {
    unique: true, partialFilterExpression: { archivedAt: null, role: { $in: ['etf', 'stock'] } },
});

const compiled: Model<IPortfolio> = (models?.Portfolio as Model<IPortfolio>) || model<IPortfolio>('Portfolio', PortfolioSchema);

export function portfolioModel(db: DbHandle): Model<IPortfolio> {
    return modelOn(db, 'Portfolio', PortfolioSchema, compiled);
}

// The two migrated Portfolios are created once per user (lib/portfolio.ts ensurePortfolios). This row says it happened,
// so a user who later deletes every Portfolio doesn't get 嘉信 and IBKR back on the next page view.
export interface IPortfolioMigration { userId: string; at: Date }
const PortfolioMigrationSchema = new Schema<IPortfolioMigration>(
    { userId: { type: String, required: true, unique: true }, at: { type: Date, required: true } },
    { collection: 'portfolio_migrations', versionKey: false }
);
const compiledMigration: Model<IPortfolioMigration> = (models?.PortfolioMigration as Model<IPortfolioMigration>) || model<IPortfolioMigration>('PortfolioMigration', PortfolioMigrationSchema);
export function portfolioMigrationModel(db: DbHandle): Model<IPortfolioMigration> {
    return modelOn(db, 'PortfolioMigration', PortfolioMigrationSchema, compiledMigration);
}
