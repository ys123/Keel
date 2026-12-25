import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// The IBKR Flex Web Service connection of a user (R10): the Flex token encrypted with lib/secrets/crypto.ts
// (AES-256-GCM, bound to the user), the Activity Flex Query ID, the token's expiry date as the user entered it, and the
// outcome of the last pull. No IBKR username or password is ever stored.
export interface IIbkrConnection {
    userId: string;
    ciphertext: string;
    iv: string;
    authTag: string;
    keyVersion: number;
    last4?: string;
    queryId: string;
    expiresOn: string; // YYYY-MM-DD
    lastSyncAt?: Date;
    /** When the router's crontab (/api/ledger/ibkr-sync) last pulled for this user; a manual pull or an upload doesn't set it */
    lastCronAt?: Date;
    lastSyncOk?: boolean;
    lastError?: string;
    lastAdded?: number;
    // Cash Transactions types the last pull didn't know: the batch waits until each is classified
    paused: { action: string; count: number; example: string }[];
    /** Records the last pull read but could not book (test report BUG-08): shown on /ledger, never dropped silently */
    lastWarningCount?: number;
    lastWarnings?: string[];
    /** R60: the ibkr_flex Portfolio the pulls go to; missing = the migrated 'ibkr' one (connectionPortfolioId) */
    portfolioId?: string;
    createdAt: Date;
    updatedAt: Date;
}

const IbkrConnectionSchema = new Schema<IIbkrConnection>(
    {
        userId: { type: String, required: true, unique: true },
        ciphertext: { type: String, required: true },
        iv: { type: String, required: true },
        authTag: { type: String, required: true },
        keyVersion: { type: Number, required: true, default: 1 },
        last4: { type: String },
        queryId: { type: String, required: true },
        expiresOn: { type: String, required: true },
        lastSyncAt: { type: Date },
        lastCronAt: { type: Date },
        lastSyncOk: { type: Boolean },
        lastError: { type: String },
        lastAdded: { type: Number },
        paused: { type: [{ _id: false, action: String, count: Number, example: String }], default: [] },
        portfolioId: { type: String },
        lastWarningCount: { type: Number },
        lastWarnings: { type: [String], default: undefined },
    },
    { timestamps: true, collection: 'ibkr_connections' }
);

const compiled: Model<IIbkrConnection> =
    (models?.IbkrConnection as Model<IIbkrConnection>) || model<IIbkrConnection>('IbkrConnection', IbkrConnectionSchema);

export function ibkrConnectionModel(db: DbHandle): Model<IIbkrConnection> {
    return modelOn(db, 'IbkrConnection', IbkrConnectionSchema, compiled);
}
