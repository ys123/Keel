import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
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
        order: { type: Number, default: 0 },
        archivedAt: { type: Date, default: null },
    },
    { timestamps: true, collection: 'portfolios', versionKey: false }
);
PortfolioSchema.index({ userId: 1, id: 1 }, { unique: true });

const compiled: Model<IPortfolio> = (models?.Portfolio as Model<IPortfolio>) || model<IPortfolio>('Portfolio', PortfolioSchema);

export function portfolioModel(db: DbHandle): Model<IPortfolio> {
    return modelOn(db, 'Portfolio', PortfolioSchema, compiled);
}
