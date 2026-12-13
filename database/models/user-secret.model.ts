import { Schema, model, models, type Document, type Model } from 'mongoose';
import { TIINGO_PLANS, type TiingoPlan } from '@/lib/tiingo-plan';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Keys saved for providers that were removed (Adanos, AlphAI, Twelve Data, Business Quant) stay in the collection,
// unread; Profile no longer lists them.
// R61: 'finnhub' (before, Finnhub was set only in the server's .env)
export const USER_SECRET_PROVIDERS = ['tiingo', 'alphavantage', 'finnhub'] as const;
export type UserSecretProvider = (typeof USER_SECRET_PROVIDERS)[number];

// One encrypted API key per user and provider. Never holds the key itself: only AES-256-GCM output (base64)
// from lib/secrets/crypto.ts and the last four characters for display.
export interface IUserSecret extends Document {
    userId: string;
    provider: UserSecretProvider;
    ciphertext: string;
    iv: string;
    authTag: string;
    keyVersion: number;
    last4?: string;
    /** Tiingo only: the plan the key is on (Profile → API keys). Missing = Starter. */
    plan?: TiingoPlan;
    createdAt: Date;
    updatedAt: Date;
}

const UserSecretSchema = new Schema<IUserSecret>(
    {
        userId: { type: String, required: true },
        provider: { type: String, enum: [...USER_SECRET_PROVIDERS], required: true },
        ciphertext: { type: String, required: true },
        iv: { type: String, required: true },
        authTag: { type: String, required: true },
        keyVersion: { type: Number, required: true, default: 1 },
        last4: { type: String },
        plan: { type: String, enum: [...TIINGO_PLANS] },
    },
    { timestamps: true, collection: 'user_secrets' }
);

UserSecretSchema.index({ userId: 1, provider: 1 }, { unique: true });

const compiledUserSecret: Model<IUserSecret> =
    (models?.UserSecret as Model<IUserSecret>) || model<IUserSecret>('UserSecret', UserSecretSchema);

export const UserSecret: Model<IUserSecret> = compiledUserSecret;

export function userSecretModel(db: DbHandle): Model<IUserSecret> {
    return modelOn(db, 'UserSecret', UserSecretSchema, compiledUserSecret);
}
