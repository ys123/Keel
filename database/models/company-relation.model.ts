import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// R77: per symbol and kind, the last parsed answer of a slow-moving source (13F holders from Alpha Vantage, peers from
// Finnhub), kept a week so a symbol costs one request a week however often its page is opened. Market data, shared by users.
export const RELATION_KINDS = ['institutions', 'peers'] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];

export interface ICompanyRelation {
    symbol: string;
    kind: RelationKind;
    /** Parsed result (InstitutionalHoldings or string[]); null = the source had nothing or failed. */
    data: unknown;
    /** Why data is null, for logs and the PR's source check: 'no-data', 'plan', 'quota', 'other' … */
    error?: string | null;
    fetchedAt: Date;
    /** Ask the source again after this. */
    until: Date;
}

const CompanyRelationSchema = new Schema<ICompanyRelation>(
    {
        symbol: { type: String, required: true },
        kind: { type: String, enum: RELATION_KINDS, required: true },
        data: { type: Schema.Types.Mixed, default: null },
        error: { type: String, default: null },
        fetchedAt: { type: Date, required: true },
        until: { type: Date, required: true },
    },
    { collection: 'company_relations', versionKey: false, minimize: false }
);

CompanyRelationSchema.index({ symbol: 1, kind: 1 }, { unique: true });

const compiled: Model<ICompanyRelation> =
    (models?.CompanyRelation as Model<ICompanyRelation>) || model<ICompanyRelation>('CompanyRelation', CompanyRelationSchema);

export function companyRelationModel(db: DbHandle): Model<ICompanyRelation> {
    return modelOn(db, 'CompanyRelation', CompanyRelationSchema, compiled);
}
