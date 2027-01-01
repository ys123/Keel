import { expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server-core';

// Production uses bufferCommands:false. Loading a model during connection setup must not
// cache a failed createCollection() promise and poison every later CSV import.
it('initializes ledger and audit indexes on the ready connection after a cold import', async () => {
    const mongo = await MongoMemoryServer.create();
    try {
        const pending = mongoose.connect(mongo.getUri('cold-start'), { bufferCommands: false, family: 4 });
        const { fillModel, cashFlowModel } = await import('@/database/models/ledger.model');
        const { auditEventModel } = await import('@/database/models/audit-event.model');
        const db = await pending;
        expect(mongoose.models.LedgerFill).toBeUndefined();
        expect(mongoose.models.LedgerCashFlow).toBeUndefined();
        expect(mongoose.models.AuditEvent).toBeUndefined();
        const fill = fillModel(db);
        const cash = cashFlowModel(db);
        const audit = auditEventModel(db);
        expect(fillModel(db)).toBe(fill);
        await Promise.all([fill.init(), cash.init(), audit.init()]);
        for (const collection of [fill.collection, cash.collection]) {
            expect(await collection.indexes()).toContainEqual(expect.objectContaining({
                key: { userId: 1, sourceRef: 1 }, unique: true,
            }));
        }
        expect(await audit.collection.indexes()).toContainEqual(expect.objectContaining({
            key: { at: 1 }, expireAfterSeconds: 365 * 24 * 3600,
        }));
    } finally {
        await mongoose.disconnect();
        await mongo.stop();
    }
}, 60_000);
