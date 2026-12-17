import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import type { FundPoint } from '@/lib/fundamentals/series';

// R76: a stock's quarterly EPS, revenue and shares outstanding from Alpha Vantage, one document per symbol, asked again
// at most once a week (lib/fundamentals/store.ts). Public data, the same for every user: no userId.
// `status`: how the last request went. A failed request keeps the series from before and sets `retryAt`.
export interface IFundamentalSeries {
    symbol: string;
    eps: FundPoint[];
    revenue: FundPoint[];
    shares: FundPoint[];
    status: string;
    fetchedAt: Date;
    retryAt?: Date | null;
}

const Point = { _id: false, period: String, date: String, value: Number };

const FundamentalSeriesSchema = new Schema<IFundamentalSeries>(
    {
        symbol: { type: String, required: true },
        eps: { type: [Point], default: [] },
        revenue: { type: [Point], default: [] },
        shares: { type: [Point], default: [] },
        status: { type: String, required: true },
        fetchedAt: { type: Date, required: true },
        retryAt: { type: Date, default: null },
    },
    { collection: 'fundamental_series', versionKey: false }
);

FundamentalSeriesSchema.index({ symbol: 1 }, { unique: true });

const compiled: Model<IFundamentalSeries> = (models?.FundamentalSeries as Model<IFundamentalSeries>) || model<IFundamentalSeries>('FundamentalSeries', FundamentalSeriesSchema);

export function fundamentalSeriesModel(db: DbHandle): Model<IFundamentalSeries> {
    return modelOn(db, 'FundamentalSeries', FundamentalSeriesSchema, compiled);
}
