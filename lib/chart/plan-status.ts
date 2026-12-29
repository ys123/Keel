import 'server-only';
import { visibleEntries } from '@/lib/ledger/visible';
import { connectToDatabase } from '@/database/mongoose';
import { fillModel } from '@/database/models/ledger.model';
import { readPolicyVersions } from '@/lib/policy-store';
import { policyAt, settingsInForce } from '@/lib/policy';
import { isInPlan } from '@/lib/chart/view';

export type PlanStatus = { inPlan: boolean; coolingDays: number };

/** R29: whether `symbol` is in the user's plan now (lib/chart/view.ts), and the cooling-off period a change would wait. */
export async function readPlanStatus(userId: string, symbol: string, now = new Date()): Promise<PlanStatus> {
    const db = await connectToDatabase();
    const [versions, held] = await Promise.all([
        readPolicyVersions(userId),
        fillModel(db).aggregate<{ qty: number }>([
            { $match: { userId, symbol, ...await visibleEntries(userId) } },
            { $group: { _id: null, qty: { $sum: '$qty' } } },
        ]),
    ]);
    const heldQty = held[0]?.qty ?? 0;
    return {
        inPlan: isInPlan({ versions, now, symbol, heldQty }),
        coolingDays: settingsInForce(policyAt(versions, now).current).coolingDays,
    };
}
