import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Per-user switches kept on the server. focusMode (T10): hide live prices on the watchlist and stock pages.
// secContactEmail (R6): the contact SEC requires in the User-Agent of EDGAR requests.
// fundingSchedule (R9): the monthly funding day and its changes, each from a cycle on ('YYYY-MM'); empty = the 8th.
// withholdingRate (R27): US withholding on distributions for the after-tax total-return line, 0 to 0.3; unset = 0.3.
// displayTimeZone: the IANA zone every time on screen is shown in (Profile → 偏好); unset = DISPLAY_TIMEZONE, else UTC.
// focusHidesMarket (R30): focus mode hides /market and the watch view too. watchPromptAt: when /market last asked.
export interface IUserPref {
    userId: string;
    focusMode: boolean;
    secContactEmail?: string;
    fundingSchedule?: { from: string; day: number }[];
    withholdingRate?: number;
    overviewRange?: "held" | "1y" | "3y";
    displayTimeZone?: string;
    focusHidesMarket?: boolean;
    /** R79: named chart templates (layers, range, interval, line), at most 20. */
    watchTemplates?: unknown;
    watchPromptAt?: Date;
    /** R68: the watch page's mode, range, line, layers and grid (lib/chart/watch-layout.ts checks it, at most 8 KB). */
    watchLayout?: unknown;
}

const UserPrefSchema = new Schema<IUserPref>(
    {
        userId: { type: String, required: true, unique: true },
        focusMode: { type: Boolean, default: false },
        secContactEmail: { type: String },
        fundingSchedule: { type: [{ _id: false, from: { type: String, required: true }, day: { type: Number, required: true } }], default: undefined },
        withholdingRate: { type: Number, min: 0, max: 0.3 },
        overviewRange: { type: String, enum: ["held", "1y", "3y"] },
        displayTimeZone: { type: String, maxlength: 64 },
        focusHidesMarket: { type: Boolean },
        watchPromptAt: { type: Date },
        watchLayout: { type: Schema.Types.Mixed },
        watchTemplates: { type: Schema.Types.Mixed },
    },
    { collection: 'user_prefs', versionKey: false, timestamps: true }
);

const compiled: Model<IUserPref> = (models?.UserPref as Model<IUserPref>) || model<IUserPref>('UserPref', UserPrefSchema);

export function userPrefModel(db: DbHandle): Model<IUserPref> {
    return modelOn(db, 'UserPref', UserPrefSchema, compiled);
}
