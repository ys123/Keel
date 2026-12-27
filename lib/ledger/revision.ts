import 'server-only';
import { randomUUID } from 'node:crypto';
import type { DbHandle } from '@/database/request-connection';

// A standalone MongoDB cannot give several collections one snapshot. Bracket
// every writer with two atomic revision changes. Concurrent writers own separate
// tickets so the first one to finish cannot make the other one's data usable.
type Revision = {
    _id: { userId: string; account: string };
    version: number;
    writers: { id: string; until: Date }[];
};
const versions = (db: DbHandle) => db.connection.db!.collection<Revision>('ledger_revisions');

export class LedgerChanged extends Error {}

export async function ledgerWrite<T>(db: DbHandle, userId: string, account: string, change: () => Promise<T>, expected?: number): Promise<T> {
    const table = versions(db);
    const filter = { _id: { userId, account } };
    // A killed process must not permanently lock out a manual edit. Multi-row
    // imports also have durable pending/failed records, which never time out.
    const ticket = { id: randomUUID(), until: new Date(Date.now() + 120_000) };
    // Optionally compare-and-set the revision used to calculate an order.
    // A matching counter alone does not permit another in-flight writer.
    const admission = expected === undefined ? filter : { ...filter,
        ...(expected === 0 ? { version: { $exists: false } } : { version: expected }),
        'writers.until': { $not: { $gt: new Date() } },
    };
    const start = { $inc: { version: 1 }, $push: { writers: ticket } };
    try {
        const result = await table.updateOne(admission, start, { upsert: !expected });
        if (!result.matchedCount && !result.upsertedCount) throw new LedgerChanged('Ledger changed before write');
    } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
        if (expected !== undefined) throw new LedgerChanged('Ledger changed before write');
        if (!(await table.updateOne(filter, start)).matchedCount) throw error;
    }
    // Renew the lease during long imports, even with multiple workers.
    const renew = setInterval(() => {
        void table.updateOne({ ...filter, 'writers.id': ticket.id },
            { $set: { 'writers.$.until': new Date(Date.now() + 120_000) } }).catch(() => undefined);
    }, 40_000);
    try {
        return await change();
    } finally {
        clearInterval(renew);
        await table.updateOne(filter, [{ $set: {
            version: { $add: ['$version', 1] },
            writers: { $filter: { input: '$writers', cond: { $and: [
                { $ne: ['$$this.id', ticket.id] }, { $gt: ['$$this.until', new Date()] },
            ] } } },
        } }]);
    }
}

export async function ledgerVersion(db: DbHandle, userId: string, account: string) {
    const state = await versions(db).findOne({ _id: { userId, account } });
    if (state?.writers.some(w => w.until.getTime() > Date.now())) throw new LedgerChanged('Ledger update in progress');
    return state?.version ?? 0;
}

export async function checkLedgerVersion(db: DbHandle, userId: string, account: string, expected: number) {
    if (expected !== await ledgerVersion(db, userId, account)) throw new LedgerChanged('Ledger changed during read');
}
