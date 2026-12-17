import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// R73: an ETF's holdings as grid symbols (Alpha Vantage ETF_PROFILE), kept a week so a grid source (an index through its
// ETF: QQQ, OEF, SPY, IWM, or any US ETF) costs one Alpha Vantage request a week and survives a restart. Rows without a
// ticker are counted in `skipped`, not kept. Market data shared by users.
export interface IEtfHoldings {
    etf: string;
    /** The fund's own "last updated" date, when Alpha Vantage gives one. */
    asOf: string | null;
    fetchedAt: Date;
    holdings: { symbol: string; weight: number }[];
    skipped: number;
}

const EtfHoldingsSchema = new Schema<IEtfHoldings>(
    {
        etf: { type: String, required: true },
        asOf: { type: String, default: null },
        fetchedAt: { type: Date, required: true },
        holdings: { type: [{ symbol: String, weight: Number, _id: false }], default: [] },
        skipped: { type: Number, default: 0 },
    },
    { collection: 'etf_holdings', versionKey: false }
);

EtfHoldingsSchema.index({ etf: 1 }, { unique: true });

const compiled: Model<IEtfHoldings> = (models?.EtfHoldings as Model<IEtfHoldings>) || model<IEtfHoldings>('EtfHoldings', EtfHoldingsSchema);

export function etfHoldingsModel(db: DbHandle): Model<IEtfHoldings> {
    return modelOn(db, 'EtfHoldings', EtfHoldingsSchema, compiled);
}
