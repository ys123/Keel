import 'server-only';
import { ledgerStatementModel, type ILedgerStatement } from '@/database/models/ledger.model';
import type { DbHandle } from '@/database/request-connection';

// A later export can omit Ending Settled Cash. In that case check the last
// known settled figure at its own cutoff until replaced by fresh evidence.
export async function settlementEvidence(db: DbHandle, userId: string, account: string,
    statement: Pick<ILedgerStatement, 'asOf' | 'settledCashCents' | 'source'>) {
    if (statement.source !== 'ibkr_flex') return {};
    const known = statement.settledCashCents != null ? statement :
        await ledgerStatementModel(db).findOne({ userId, account, source: 'ibkr_flex',
            asOf: { $lt: statement.asOf }, settledCashCents: { $ne: null } },
        { asOf: 1, settledCashCents: 1 }).sort({ asOf: -1 }).lean();
    return known ? { settledCashCents: known.settledCashCents, settledAsOf: known.asOf } : {};
}
