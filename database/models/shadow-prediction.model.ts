import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Shadow predictions (T9): one row per signal, symbol and buy week. What the signal would have ordered (known before
// the buy date's open) and, once the week is over, the fill price the rule got and the one the signal would have got,
// replayed from daily bars. Market data plus a fixed rule, so shared by every user. Prices in integer cents.
export interface IShadowPrediction {
    signal: string;
    symbol: string;
    weekStart: string;        // Monday, YYYY-MM-DD
    buyDate: string;
    referenceSplit?: number;
    referenceCents?: number; // the adjusted reference P and markup the prediction used (C-09 executable replay)
    markup?: number;
    predictedLimit: number | null;
    predictedLadder: { leg: number; weight: number; offset: number; limitCents: number }[] | null;
    ruleFillPrice: number | null;
    shadowFillPrice: number | null;
    createdAt: Date;
    settledAt: Date | null;
}

const ShadowPredictionSchema = new Schema<IShadowPrediction>(
    {
        signal: { type: String, required: true },
        symbol: { type: String, required: true },
        weekStart: { type: String, required: true },
        buyDate: { type: String, required: true },
        referenceSplit: Number,
        referenceCents: Number,
        markup: Number,
        predictedLimit: { type: Number, default: null },
        predictedLadder: { type: [{ _id: false, leg: Number, weight: Number, offset: Number, limitCents: Number }], default: null },
        ruleFillPrice: { type: Number, default: null },
        shadowFillPrice: { type: Number, default: null },
        createdAt: { type: Date, required: true },
        settledAt: { type: Date, default: null },
    },
    { collection: 'shadow_predictions', versionKey: false }
);

ShadowPredictionSchema.index({ signal: 1, symbol: 1, weekStart: 1 }, { unique: true });

const compiled: Model<IShadowPrediction> =
    (models?.ShadowPrediction as Model<IShadowPrediction>) || model<IShadowPrediction>('ShadowPrediction', ShadowPredictionSchema);

export function shadowPredictionModel(db: DbHandle): Model<IShadowPrediction> {
    return modelOn(db, 'ShadowPrediction', ShadowPredictionSchema, compiled);
}
