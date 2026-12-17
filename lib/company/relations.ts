// R77: a stock's top institutional holders (Alpha Vantage INSTITUTIONAL_HOLDINGS, 13F, quarterly) and its peers
// (Finnhub /stock/peers). Pure parsing, shared by the server store and the tests.

export const TOP_HOLDERS = 20;
export const MAX_PEERS = 12;
const SYMBOL = /^[A-Z0-9.-]{1,12}$/;

export type InstitutionalHolder = {
    name: string;
    shares: number;
    /** Shares added (+) or sold (−) since the holder's previous 13F. */
    change: number | null;
    /** The same change as a percentage of the previous position (Alpha Vantage's own figure). */
    changePct: number | null;
    changeType: 'new' | 'increased' | 'decreased' | 'unchanged' | null;
    /** Quarter end of the holder's latest 13F (holders file at different times). */
    reported: string | null;
};

export type InstitutionalHoldings = {
    totalHolders: number | null;
    /** Percent of shares outstanding held by 13F filers. */
    ownershipPct: number | null;
    holdersIncreased: number | null;
    holdersDecreased: number | null;
    /** The largest holders by shares held, at most TOP_HOLDERS. */
    holders: InstitutionalHolder[];
};

export type CompanyRelations = {
    /** null = not available (no Alpha Vantage key, plan, no 13F data, or the request failed): the section is hidden. */
    institutions: InstitutionalHoldings | null;
    /** null or [] = hidden. */
    peers: string[] | null;
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    const s = v.replace(/[%,\s]/g, '');
    if (s === '' || s === 'None') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
};
const CHANGE_TYPES = new Set(['new', 'increased', 'decreased', 'unchanged']);

export function parseInstitutionalHoldings(body: unknown): InstitutionalHoldings | null {
    if (!isObject(body) || !Array.isArray(body.holdings)) return null;
    const holders: InstitutionalHolder[] = [];
    for (const row of body.holdings) {
        if (!isObject(row)) continue;
        const name = typeof row.holder_name === 'string' ? row.holder_name.trim().slice(0, 120) : '';
        const shares = num(row.shares_held);
        if (!name || shares === null || shares <= 0) continue;
        const type = typeof row.change_type === 'string' ? row.change_type.toLowerCase() : '';
        const reported = typeof row.last_reported === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.last_reported) ? row.last_reported : null;
        holders.push({
            name, shares, change: num(row.shares_changed), changePct: num(row.shares_changed_percentage),
            changeType: CHANGE_TYPES.has(type) ? (type as InstitutionalHolder['changeType']) : null, reported,
        });
    }
    if (holders.length === 0) return null;
    // Alpha Vantage lists the largest first, but don't rely on it
    holders.sort((a, b) => b.shares - a.shares);
    return {
        totalHolders: num(body.total_institutional_holders),
        ownershipPct: num(body.total_institutional_ownership_percentage),
        holdersIncreased: num(body.holders_with_increased_holdings),
        holdersDecreased: num(body.holders_with_decreased_holdings),
        holders: holders.slice(0, TOP_HOLDERS),
    };
}

/** Finnhub /stock/peers answers a list of symbols that includes the symbol itself. */
export function parsePeers(body: unknown, self: string): string[] | null {
    if (!Array.isArray(body)) return null;
    const me = self.toUpperCase();
    const out: string[] = [];
    for (const v of body) {
        if (typeof v !== 'string') continue;
        const s = v.trim().toUpperCase();
        if (s === me || !SYMBOL.test(s) || out.includes(s)) continue;
        out.push(s);
        if (out.length >= MAX_PEERS) break;
    }
    return out;
}
