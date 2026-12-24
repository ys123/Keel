'use server';

import { isRateLimited } from '@/lib/rate-limit';
import { requireUserId, requireUserIdForRead } from '@/lib/better-auth/auth';
import { getReference, type Reference } from '@/lib/market/reference';
import { getQuote } from '@/lib/actions/finnhub.actions';
import { getBaseRates } from '@/lib/market/base-rates';
import type { BaseRates } from '@/lib/base-rates';
import { getExposure, type ExposureView } from '@/lib/market/exposure';
import { getAllocation, type AllocationView } from '@/lib/market/allocation';

const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;

// The calculator page asks for the reference close and markup of whichever ETF it is showing.
export async function fetchReference(symbol: string): Promise<Reference | null> {
    await requireUserIdForRead();
    const s = String(symbol ?? '').trim().toUpperCase();
    if (!SYMBOL.test(s)) return null;
    return getReference(s);
}

// The order card's fallback live price when the Tiingo stream has been silent for two minutes: Finnhub /quote for
// the one symbol on the card, cached 55 seconds and shared, polled once a minute (well under Finnhub's 60 a minute).
export async function fetchOrderQuote(symbol: string): Promise<{ c: number; t: number } | null> {
    const userId = await requireUserId();
    const s = typeof symbol === 'string' ? symbol.trim().toUpperCase() : '';
    if (!SYMBOL.test(s) || await isRateLimited(`order-quote:user:${userId}`, 60, 60)
        || await isRateLimited('order-quote:instance', 300, 60)) return null;
    const q = await getQuote(s, 55);
    return q && typeof q.c === 'number' && q.c > 0 ? { c: q.c, t: typeof q.t === 'number' ? q.t : 0 } : null;
}

// The one line of base rates under the order card (T5): how often a buy at the close went below its price soon after.
export async function fetchBaseRates(symbol: string): Promise<BaseRates | null> {
    await requireUserIdForRead();
    const s = String(symbol ?? '').trim().toUpperCase();
    if (!SYMBOL.test(s)) return null;
    return getBaseRates(s).catch(() => null);
}

// The stock reminder row (T7): share of the IBKR account (the 15% rule) and the look-through share as a reference.
export async function fetchExposure(symbol: string): Promise<ExposureView | null> {
    await requireUserIdForRead();
    const s = String(symbol ?? '').trim().toUpperCase();
    if (!SYMBOL.test(s)) return null;
    return getExposure(s).catch(() => null);
}

// The basket against the target weights in force (R1): which ETF is furthest under its target.
export async function fetchAllocation(): Promise<AllocationView | null> {
    await requireUserIdForRead();
    return getAllocation().catch(() => null);
}
