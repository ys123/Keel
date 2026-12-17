import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Per tracked symbol (R18): when its daily bars were last requested from Tiingo, and the reason of the last failure, so
// Profile can say "last failed: 429, Dec 5 06:00" instead of just "no bars stored yet". Market data, shared by users.
export const BAR_FAILURE_REASONS = ['notFound', 'noData', 'rateLimited', 'network', 'invalidKey'] as const;
export type BarFailureReason = (typeof BAR_FAILURE_REASONS)[number];

// R54: why a symbol's bars are stored. held/basket/watchlist come from the ledger, the policies and watchlists;
// viewed = opened on a stock page, compared on /market or picked in search while the background key was on Power;
// grid (R73) = in a grid source (an index or ETF's holdings) opened on the watch page while on Power.
export const STORE_ORIGINS = ['held', 'basket', 'watchlist', 'viewed', 'grid'] as const;
export type StoreOrigin = (typeof STORE_ORIGINS)[number];

export interface IMarketBarStatus {
    symbol: string;
    lastAttemptAt?: Date;
    lastSuccessAt?: Date | null;
    lastError?: BarFailureReason | null;
    lastErrorAt?: Date | null;
    /** R54: first time bars of the symbol were stored; null = never stored (only shown from memory). */
    storedSince?: Date | null;
    origin?: StoreOrigin | null;
    /** Newest stored bar's date (YYYY-MM-DD), so Profile counts "updated today" without reading every symbol's bars. */
    lastDate?: string | null;
    /** Record only: never used to stop updating a symbol. */
    lastViewedAt?: Date | null;
    /** Accounts that looked at the symbol, so Profile lists only the viewer's own (other accounts' never leak). */
    viewedBy?: string[];
    /** R71: when every stored bar of the symbol got its volume (a ten-year fetch). null = rows from before R71 may lack
     *  it; sync-bars and scripts/backfill-volume.mjs fill those and set this, so an interrupted backfill resumes here. */
    volumeFilledAt?: Date | null;
}

const MarketBarStatusSchema = new Schema<IMarketBarStatus>(
    {
        symbol: { type: String, required: true },
        lastAttemptAt: { type: Date },
        lastSuccessAt: { type: Date, default: null },
        lastError: { type: String, enum: [...BAR_FAILURE_REASONS, null], default: null },
        lastErrorAt: { type: Date, default: null },
        storedSince: { type: Date, default: null },
        origin: { type: String, enum: [...STORE_ORIGINS, null], default: null },
        lastDate: { type: String, default: null },
        lastViewedAt: { type: Date, default: null },
        viewedBy: { type: [String], default: undefined },
        volumeFilledAt: { type: Date, default: null },
    },
    { collection: 'market_bar_status', versionKey: false }
);

MarketBarStatusSchema.index({ symbol: 1 }, { unique: true });
MarketBarStatusSchema.index({ storedSince: 1 });

const compiled: Model<IMarketBarStatus> =
    (models?.MarketBarStatus as Model<IMarketBarStatus>) || model<IMarketBarStatus>('MarketBarStatus', MarketBarStatusSchema);

export function marketBarStatusModel(db: DbHandle): Model<IMarketBarStatus> {
    return modelOn(db, 'MarketBarStatus', MarketBarStatusSchema, compiled);
}
