import 'server-only';
import { cache } from 'react';
import { connectToDatabase } from '@/database/mongoose';
import { activeTrades, disputedTrades } from './trade-review';
import { ledgerImportModel } from '@/database/models/ledger.model';

// Only the importer itself should see partial writes when checking existing refs.
// Cache per request, never globally. Old/manual rows without importId remain visible.
export const visibleEntries = cache(async (userId: string) => {
    const db = await connectToDatabase();
    const hidden = await ledgerImportModel(db).find({ userId, state: { $in: ['pending', 'failed'] } }, { _id: 1 }).lean();
    const disputes = await disputedTrades(db, userId);
    return { ...activeTrades, ...(disputes.length && { _id: { $nin: disputes.map(f => f._id) } }),
        ...(hidden.length && { importId: { $nin: hidden.map(r => String(r._id)) } }) };
});
