import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Daily bars from Tiingo, one row per symbol and exchange date (YYYY-MM-DD, which is also the ex-date of divCash).
// Shared by every user: market data, not account data. Raw open/high/low/close; adjClose is Tiingo's split- and
// dividend-adjusted close as of fetchedAt.
export interface IMarketDailyBar {
    symbol: string;
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    adjClose: number;
    divCash: number;
    splitFactor: number;
    /** R71: shares traded that day, raw and split-adjusted. null on rows stored before R71 until the backfill reaches them. */
    volume?: number | null;
    adjVolume?: number | null;
    source: 'tiingo';
    fetchedAt: Date;
}

const MarketDailyBarSchema = new Schema<IMarketDailyBar>(
    {
        symbol: { type: String, required: true },
        date: { type: String, required: true },
        open: { type: Number, required: true },
        high: { type: Number, required: true },
        low: { type: Number, required: true },
        close: { type: Number, required: true },
        adjClose: { type: Number, required: true },
        divCash: { type: Number, default: 0 },
        splitFactor: { type: Number, default: 1 },
        volume: { type: Number, default: null },
        adjVolume: { type: Number, default: null },
        source: { type: String, enum: ['tiingo'], required: true },
        fetchedAt: { type: Date, required: true },
    },
    { collection: 'market_daily_bars', versionKey: false }
);

MarketDailyBarSchema.index({ symbol: 1, date: 1 }, { unique: true });

const compiled: Model<IMarketDailyBar> =
    (models?.MarketDailyBar as Model<IMarketDailyBar>) || model<IMarketDailyBar>('MarketDailyBar', MarketDailyBarSchema);

export function marketDailyBarModel(db: DbHandle): Model<IMarketDailyBar> {
    return modelOn(db, 'MarketDailyBar', MarketDailyBarSchema, compiled);
}
