import 'server-only';
import { connectToDatabase } from '@/database/mongoose';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import type { Order } from '@/lib/order-calc';

export type DecisionLeg = Order & { tif: 'Day' | 'GTC' };
export type Decision = {
    account: string; date: string; symbol: string; cycle: string;
    reference: number; markup: number; legs: DecisionLeg[]; amount: number;
    ledgerVersion: number; policyVersion: number; carry: number; ladder: boolean;
};
export type RecordedDecision = Decision & { ref: string; placed: boolean };

// A recorded quote is evidence of the calculation only, never of a fill.
// Prefer an explicitly marked revision. Conflicting unmarked quotes are unknown.
export async function decisionHistory(userId: string, account: string | null) {
    const result = new Map<string, RecordedDecision | null>();
    if (!account) return result;
    const db = await connectToDatabase();
    const rows = await behaviorEventModel(db).find({ userId, type: { $in: ['order_decision', 'order_placed'] },
        'data.account': account }, { ref: 1, data: 1, date: 1, type: 1 }).sort({ at: 1, _id: 1 }).lean();
    const placed = new Map(rows.filter(r => r.type === 'order_placed').map(r => [r.date, r.data?.decisionRef]));
    for (const r of rows) {
        if (!r.date || !r.ref || r.type !== 'order_decision' || !r.data || !Array.isArray(r.data.legs)) continue;
        const chosen = placed.get(r.date);
        if (chosen && chosen !== r.ref) continue;
        const d = r.data as Decision;
        if (d.account !== account || d.date !== r.date) continue;
        result.set(r.date, !chosen && result.has(r.date) ? null : { ...d, ref: r.ref, placed: chosen === r.ref });
    }
    return result;
}

/** A correction never carries a link to an inactive fill over to another row. */
export async function executionReceipts(userId: string, account: string, active: Set<string>) {
    const db = await connectToDatabase();
    const events = await behaviorEventModel(db).find({userId,type:'order_receipt','data.account':account},{data:1}).lean();
    return events.map(row => {
        const r = row.data as import('@/lib/review/execution').Receipt;
        return r.fillId && !active.has(r.fillId) ? { ...r, qty: undefined } : r;
    });
}
