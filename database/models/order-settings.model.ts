import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import type { OrderSettings } from '@/lib/order-settings';

// The weekly order's settings per user (R12), so every browser shows the same order. Sanitized before writing.
export interface IOrderSettings {
    revision?: number;
    userId: string;
    settings: OrderSettings;
    // R17: boundary-week choices, keyed by the week's last buy date. Kept apart from `settings`, which the browser
    // saves whole, so a choice can only change through setBoundaryChoice (and its lock).
    boundary?: Record<string, { choice: 'split' | 'merge'; at: Date }>;
    updatedAt: Date;
}

const OrderSettingsSchema = new Schema<IOrderSettings>(
    {
        revision: Number,
        userId: { type: String, required: true, unique: true },
        settings: { type: Schema.Types.Mixed, required: true },
        boundary: { type: Schema.Types.Mixed },
    },
    { collection: 'order_settings', versionKey: false, timestamps: { createdAt: false, updatedAt: true }, minimize: false }
);

const compiled: Model<IOrderSettings> =
    (models?.OrderSettings as Model<IOrderSettings>) || model<IOrderSettings>('OrderSettings', OrderSettingsSchema);

export function orderSettingsModel(db: DbHandle): Model<IOrderSettings> {
    return modelOn(db, 'OrderSettings', OrderSettingsSchema, compiled);
}
