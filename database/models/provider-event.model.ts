import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Market-data source events (R3), so health and the Tiingo request budget survive a container restart. One row per
// Tiingo request (request: true; the budget counts these), plus success/failure marks for Finnhub and Alpha Vantage
// at most once a minute each. IBKR Flex syncs (R10) write one row each, with how many ledger rows they added; so do daily-bar fill runs (R18, job 'sync-bars'). Rows expire after 30 days.
export interface IProviderEvent {
    provider: 'tiingo' | 'finnhub' | 'alphavantage' | 'ibkr';
    ok: boolean;
    error?: string;
    added?: number; // ibkr: rows a sync added; tiingo sync-bars: symbols that got their first bars
    failed?: number; // tiingo sync-bars: symbols whose request failed
    job?: 'sync-bars'; // tiingo: a background fill run (R18), not a request
    trigger?: 'manual'; // sync-bars started from Profile's "Pull now" (R61); missing = the router's crontab
    userId?: string; // ibkr: whose ledger
    request: boolean;
    at: Date;
}

export const PROVIDER_EVENT_TTL_SECONDS = 30 * 24 * 3600;

const ProviderEventSchema = new Schema<IProviderEvent>(
    {
        provider: { type: String, enum: ['tiingo', 'finnhub', 'alphavantage', 'ibkr'], required: true },
        ok: { type: Boolean, required: true },
        error: { type: String },
        added: { type: Number },
        failed: { type: Number },
        job: { type: String, enum: ['sync-bars'] },
        trigger: { type: String, enum: ['manual'] },
        userId: { type: String },
        request: { type: Boolean, default: false },
        at: { type: Date, required: true },
    },
    { collection: 'provider_events', versionKey: false }
);

ProviderEventSchema.index({ at: 1 }, { expireAfterSeconds: PROVIDER_EVENT_TTL_SECONDS });
ProviderEventSchema.index({ provider: 1, ok: 1, at: -1 });
ProviderEventSchema.index({ provider: 1, request: 1, at: -1 });

const compiled: Model<IProviderEvent> =
    (models?.ProviderEvent as Model<IProviderEvent>) || model<IProviderEvent>('ProviderEvent', ProviderEventSchema);

export function providerEventModel(db: DbHandle): Model<IProviderEvent> {
    return modelOn(db, 'ProviderEvent', ProviderEventSchema, compiled);
}
