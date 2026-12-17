import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import type { GridRange, RangeStats } from '@/lib/chart/grid';

// R73: each stored symbol's statistics for every grid range (this month … 10 years), worked out from its daily bars
// after the nightly sync-bars and when a grid source is first filled (lib/market/period-stats.ts). The grid's paging and
// sorting read only this collection, never the daily bars (B285). Market data shared by users; the after-tax numbers
// are kept per withholding rate in use (byW.w30 = 30%).
export interface IMarketPeriodStats {
    symbol: string;
    /** Newest bar the numbers include (YYYY-MM-DD). */
    asOf: string;
    lastClose: number;
    byW: Record<string, Partial<Record<GridRange, RangeStats>>>;
    updatedAt: Date;
}

const MarketPeriodStatsSchema = new Schema<IMarketPeriodStats>(
    {
        symbol: { type: String, required: true },
        asOf: { type: String, required: true },
        lastClose: { type: Number, required: true },
        byW: { type: Schema.Types.Mixed, default: {} },
        updatedAt: { type: Date, default: Date.now },
    },
    { collection: 'market_period_stats', versionKey: false, minimize: false }
);

MarketPeriodStatsSchema.index({ symbol: 1 }, { unique: true });

const compiled: Model<IMarketPeriodStats> =
    (models?.MarketPeriodStats as Model<IMarketPeriodStats>) || model<IMarketPeriodStats>('MarketPeriodStats', MarketPeriodStatsSchema);

export function marketPeriodStatsModel(db: DbHandle): Model<IMarketPeriodStats> {
    return modelOn(db, 'MarketPeriodStats', MarketPeriodStatsSchema, compiled);
}
