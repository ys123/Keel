import 'server-only';
import { getLedger } from '@/lib/actions/ledger.actions';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { portfolioByRole } from '@/lib/portfolio';
import { getPolicyState } from '@/lib/actions/policy.actions';
import { getLedgerPrices } from '@/lib/ledger/prices';
import { valueLedger } from '@/lib/ledger/value';
import { allocationVsTargets, settingsInForce, type Allocation } from '@/lib/policy';

export type AllocationView = { version: number | null; rows: Allocation[] };

// The ETF basket at the last close against the target weights of the policy version in force (R1), most
// underweight first. A target change still cooling off does not apply yet.
export async function getAllocation(): Promise<AllocationView> {
    const policy = await getPolicyState();
    const targets = settingsInForce(policy.current).etfTargets;
    // R60: the ETF Portfolio's holdings only. Without one there is nothing to weigh (getLedger() would fall back to
    // another Portfolio, e.g. the stock one, and compare its holdings with the ETF targets).
    const etf = await portfolioByRole(await requireUserIdForRead(), 'etf');
    if (!etf) return { version: policy.current?.version ?? null, rows: allocationVsTargets(targets, {}) };
    const view = await getLedger(etf.id);
    const symbols = Object.keys(view.holdings.positions);
    const prices = symbols.length ? await getLedgerPrices(symbols) : { prices: {} };
    const value = valueLedger(view.entries, prices.prices);
    const values: Record<string, number> = {};
    for (const p of value.positions) if (p.qty > 0 && p.marketValueCents !== null) values[p.symbol] = p.marketValueCents;
    return { version: policy.current?.version ?? null, rows: allocationVsTargets(targets, values) };
}
