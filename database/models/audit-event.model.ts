import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Operation records for secrets (R35): saving, replacing, removing and testing an IBKR token or an API key. One row per
// attempt, refused ones included. Never holds the token or key: only who, when, what, the outcome and the last four
// characters the UI already shows. Kept apart from provider_events, which drives data-source health and the Tiingo
// budget. Rows expire after a year.
export const AUDIT_TARGETS = ['ibkr', 'schwabApp', 'tiingo', 'alphavantage', 'finnhub', 'portfolio'] as const;
export type AuditTarget = (typeof AUDIT_TARGETS)[number];
// R61: 'pull' = a manual "pull now" (no secret is touched). R60: target 'portfolio' with create / update / archive /
// unarchive / delete (last4 unused).
export const AUDIT_OPS = ['save', 'replace', 'update', 'delete', 'test', 'pull', 'create', 'archive', 'unarchive'] as const;
export type AuditOp = (typeof AUDIT_OPS)[number];

export interface IAuditEvent {
    userId: string;
    target: AuditTarget;
    op: AuditOp;
    /** 'ok' or the refusal / failure code the action returned (wrong-password, rejected, invalid, ...) */
    result: string;
    last4?: string;
    at: Date;
}

export const AUDIT_EVENT_TTL_SECONDS = 365 * 24 * 3600;

const AuditEventSchema = new Schema<IAuditEvent>(
    {
        userId: { type: String, required: true },
        target: { type: String, enum: AUDIT_TARGETS, required: true },
        op: { type: String, enum: AUDIT_OPS, required: true },
        result: { type: String, required: true, maxlength: 40 },
        last4: { type: String, maxlength: 4 },
        at: { type: Date, required: true },
    },
    { collection: 'audit_events', versionKey: false }
);

AuditEventSchema.index({ userId: 1, at: -1 });
AuditEventSchema.index({ at: 1 }, { expireAfterSeconds: AUDIT_EVENT_TTL_SECONDS });

const compiled: Model<IAuditEvent> =
    (models?.AuditEvent as Model<IAuditEvent>) || model<IAuditEvent>('AuditEvent', AuditEventSchema);

export function auditEventModel(db: DbHandle): Model<IAuditEvent> {
    return modelOn(db, 'AuditEvent', AuditEventSchema, compiled);
}
