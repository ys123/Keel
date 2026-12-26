import { visibleEntries } from '@/lib/ledger/visible';
import 'server-only';
import { getPortfolios } from '@/lib/portfolio';
import { connectToDatabase } from '@/database/mongoose';
import { fillModel } from '@/database/models/ledger.model';
import { nowInNewYork } from '@/lib/nyse-calendar';

/** Only the selected server-rendered single chart needs a holding date.
 * Do not add fills or extra reads to general watch lookups, peers or live updates. */
export async function readHoldingStart(userId: string, symbol: string): Promise<string | null> {
    const accounts = (await getPortfolios(userId)).map(p => p.id);
    if (!accounts.length) return null;
    const first = await fillModel(await connectToDatabase())
        .findOne({ userId, ...await visibleEntries(userId), symbol, account: { $in: accounts }, qty: { $gt: 0 }, effectiveDate: { $lte: nowInNewYork().date } }, { effectiveDate: 1 })
        .sort({ effectiveDate: 1 }).lean();
    return typeof first?.effectiveDate === 'string' ? first.effectiveDate : null;
}
