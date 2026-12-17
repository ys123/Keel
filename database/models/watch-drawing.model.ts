import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// R70: the lines, shapes and notes a user drew on a symbol's watch chart. At most 200 per user and symbol
// (lib/chart/drawings.ts). `basis`: the line it was drawn on (after-tax, before-tax, price); it shows only there.
export interface IWatchDrawing {
    userId: string;
    drawingId: string;
    symbol: string;
    kind: string;
    basis: string;
    points: { time: string; price: number }[];
    text?: string;
    style?: { color?: string };
    createdAt?: Date;
    updatedAt?: Date;
}

const WatchDrawingSchema = new Schema<IWatchDrawing>(
    {
        userId: { type: String, required: true },
        drawingId: { type: String, required: true },
        symbol: { type: String, required: true },
        kind: { type: String, required: true },
        basis: { type: String, required: true },
        points: { type: [{ _id: false, time: String, price: Number }], required: true },
        text: { type: String },
        style: { type: Schema.Types.Mixed },
    },
    { collection: 'watch_drawings', versionKey: false, timestamps: true }
);

WatchDrawingSchema.index({ userId: 1, symbol: 1 });
WatchDrawingSchema.index({ userId: 1, drawingId: 1 }, { unique: true });

const compiled: Model<IWatchDrawing> = (models?.WatchDrawing as Model<IWatchDrawing>) || model<IWatchDrawing>('WatchDrawing', WatchDrawingSchema);

export function watchDrawingModel(db: DbHandle): Model<IWatchDrawing> {
    return modelOn(db, 'WatchDrawing', WatchDrawingSchema, compiled);
}
