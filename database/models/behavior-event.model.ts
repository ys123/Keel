import { Schema, model, models, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Behaviour events (T10), first-party only: nothing goes to a third-party analytics service.
//   page_view      a signed-in page load (path, time)
//   off_plan_fill  a ledger fill outside the plan (ref = the fill's id, date = its trade date)
//   unknown_fill   an in-window buy with no order-link credential: cannot be told from a same-day extra (C-14)
//   regret_score   1 (calm) to 5 (regret) after a buy, or skipped (score null); ref = the fill's id
//   rule_change    a change to the rules or to focus mode (data says what)
//   order_placed   the user says this week's order is placed (R12; ref = buy date + portfolio, legacy date only, data.symbol)
//   boundary_choice split or merge for a boundary week (R17; date = its last buy date, data: last, d1, choice)
//   stock_review   the 30%-under-cost review of a stock (R26; data: symbol, verdict holds|broken, decisionVersion, drawdown)
//   view_switch    the decision/watch switch on a stock page (R29; data: symbol, to plan|watch)
//   watch_session  time on /market or a watch view (R30; at = when it started, path, data.seconds)
//   watch_note     a text note drawn on a watch chart (R70; ref = the drawing's id, data: symbol, time, text)
export const BEHAVIOR_TYPES = ['page_view', 'off_plan_fill', 'unknown_fill', 'regret_score', 'rule_change', 'order_placed', 'receipt_check', 'boundary_choice', 'stock_review', 'view_switch', 'watch_session', 'overview_expand_on_buy_day', 'watch_note'] as const;
export type BehaviorType = (typeof BEHAVIOR_TYPES)[number];

export interface IBehaviorEvent {
    userId: string;
    type: BehaviorType;
    at: Date;
    path?: string;
    ref?: string;
    date?: string;
    score?: number | null;
    data?: Record<string, unknown>;
}

const BehaviorEventSchema = new Schema<IBehaviorEvent>(
    {
        userId: { type: String, required: true, index: true },
        type: { type: String, enum: BEHAVIOR_TYPES, required: true },
        at: { type: Date, required: true },
        path: { type: String },
        ref: { type: String },
        date: { type: String },
        score: { type: Number, default: undefined },
        data: { type: Schema.Types.Mixed },
    },
    { collection: 'behavior_events', versionKey: false }
);

BehaviorEventSchema.index({ userId: 1, type: 1, at: 1 });
BehaviorEventSchema.index({ userId: 1, type: 1, ref: 1 }, { unique: true, partialFilterExpression: { ref: { $type: 'string' } } });

const compiled: Model<IBehaviorEvent> =
    (models?.BehaviorEvent as Model<IBehaviorEvent>) || model<IBehaviorEvent>('BehaviorEvent', BehaviorEventSchema);

export function behaviorEventModel(db: DbHandle): Model<IBehaviorEvent> {
    return modelOn(db, 'BehaviorEvent', BehaviorEventSchema, compiled);
}
