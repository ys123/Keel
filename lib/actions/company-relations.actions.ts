import 'server-only';
// R77: a stock's top institutional holders and its peers, for the "Owners & peers" tab of the stock page's watch view.
// Not a 'use server' module: the browser reaches it only over /api/background (lib/background/registry.ts), when the
// tab is opened. Each source is asked at most once a week per symbol (company_relations), whoever opens the page.

import { connectToDatabase } from '@/database/mongoose';
import { companyRelationModel, type RelationKind } from '@/database/models/company-relation.model';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { isRateLimited } from '@/lib/rate-limit';
import { hasFinnhubCompanyData } from '@/lib/markets';
import { isFund } from '@/lib/market/is-fund';
import { FINNHUB_BASE_URL, request as finnhubRequest } from '@/lib/market/finnhub-client';
import { fetchAlphaVantageUncached } from '@/lib/actions/fundamentals.actions';
import { parseInstitutionalHoldings, parsePeers, type CompanyRelations } from '@/lib/company/relations';

export const RELATION_TTL_MS = 7 * 24 * 3600_000;
// A failure is asked again sooner, by kind (the plan won't change by itself; quota resets daily)
const FAILURE_TTL_MS: Record<string, number> = { plan: 7 * 24 * 3600_000, 'no-data': 7 * 24 * 3600_000, invalid: 3600_000, quota: 6 * 3600_000, burst: 60_000, other: 3600_000 };
// The full 13F list of a large company is ~2 MB
const INSTITUTIONS_TIMEOUT_MS = 20_000;
const SYMBOL = /^[A-Z0-9.-]{1,12}$/;

type Fetched = { data: unknown; error: string | null; ttl: number };
const inFlight = new Map<string, Promise<unknown>>();

async function cached(symbol: string, kind: RelationKind, load: () => Promise<Fetched | null>, now = Date.now()): Promise<unknown> {
    const db = await connectToDatabase();
    const Relation = companyRelationModel(db);
    const hit = await Relation.findOne({ symbol, kind }).lean();
    if (hit && hit.until.getTime() > now) return hit.data;
    const key = `${kind}:${symbol}`;
    let pending = inFlight.get(key);
    if (!pending) {
        pending = (async () => {
            const fetched = await load();
            // No key: nothing stored, so adding a key later shows the data at once
            if (!fetched) return null;
            await Relation.updateOne(
                { symbol, kind },
                { $set: { data: fetched.data, error: fetched.error, fetchedAt: new Date(now), until: new Date(now + fetched.ttl) } },
                { upsert: true },
            );
            return fetched.data;
        })().finally(() => inFlight.delete(key));
        inFlight.set(key, pending);
    }
    return pending;
}

async function loadInstitutions(symbol: string): Promise<Fetched | null> {
    const outcome = await fetchAlphaVantageUncached('INSTITUTIONAL_HOLDINGS', { symbol }, INSTITUTIONS_TIMEOUT_MS);
    if (!outcome) return null;
    if (!outcome.ok) return { data: null, error: outcome.error, ttl: FAILURE_TTL_MS[outcome.error] ?? 3600_000 };
    const parsed = parseInstitutionalHoldings(outcome.body);
    return parsed ? { data: parsed, error: null, ttl: RELATION_TTL_MS } : { data: null, error: 'no-data', ttl: FAILURE_TTL_MS['no-data'] };
}

async function loadPeers(symbol: string): Promise<Fetched | null> {
    try {
        const body = await finnhubRequest<unknown>(`${FINNHUB_BASE_URL}/stock/peers?symbol=${encodeURIComponent(symbol)}`);
        const peers = parsePeers(body, symbol);
        return peers ? { data: peers, error: null, ttl: RELATION_TTL_MS } : { data: null, error: 'no-data', ttl: RELATION_TTL_MS };
    } catch (e) {
        // No Finnhub key: nothing stored
        if (e instanceof Error && /No Finnhub API key/.test(e.message)) return null;
        console.warn(`[company-relations] finnhub peers ${symbol} failed`);
        return { data: null, error: 'other', ttl: FAILURE_TTL_MS.other };
    }
}

/** Never throws: a part that can't be had is null and the tab hides it (B292: a failure hides the block, no error). */
export async function getCompanyRelations(symbol: unknown): Promise<CompanyRelations> {
    const none: CompanyRelations = { institutions: null, peers: null };
    const userId = await requireUserIdForRead();
    if (typeof symbol !== 'string') return none;
    const s = symbol.trim().toUpperCase();
    if (!SYMBOL.test(s) || !hasFinnhubCompanyData(s)) return none;
    if (await isRateLimited(`company-relations:${userId}`, 60, 600)) return none;
    // 13F holders and peers are a company's; a fund gets neither (and Alpha Vantage would spend a request on it)
    if (await isFund(s).catch(() => false)) return none;
    const [institutions, peers] = await Promise.all([
        cached(s, 'institutions', () => loadInstitutions(s)).catch((e) => { console.warn('[company-relations] institutions', s, e); return null; }),
        cached(s, 'peers', () => loadPeers(s)).catch((e) => { console.warn('[company-relations] peers', s, e); return null; }),
    ]);
    return {
        institutions: (institutions as CompanyRelations['institutions']) ?? null,
        peers: Array.isArray(peers) && peers.length > 0 ? (peers as string[]) : null,
    };
}

// Tests only
export async function resetCompanyRelationsInFlight() {
    inFlight.clear();
}
