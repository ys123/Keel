import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/quotes/stream/route';
import { parseTiingoWsMessage } from '@/lib/tiingo-ws';
import type { StreamPrice } from '@/lib/market/tiingo-stream';

const stubs = vi.hoisted(() => ({
    getAuthoritativeSession: vi.fn(), getApiKey: vi.fn(), isRateLimited: vi.fn(), getLiveQuotes: vi.fn(),
    listenToTiingo: vi.fn(), stop: vi.fn(),
}));
vi.mock('@/lib/better-auth/auth', () => ({ getAuthoritativeSession: stubs.getAuthoritativeSession }));
vi.mock('@/lib/secrets/api-keys', () => ({ getApiKey: stubs.getApiKey }));
vi.mock('@/lib/rate-limit', () => ({ isRateLimited: stubs.isRateLimited }));
vi.mock('@/lib/actions/finnhub.actions', () => ({ getLiveQuotes: stubs.getLiveQuotes }));
vi.mock('@/lib/market/tiingo-stream', () => ({ listenToTiingo: stubs.listenToTiingo }));

const request = (symbols = 'QQQI', signal?: AbortSignal) =>
    new NextRequest('https://example.test/api/quotes/stream?symbols=' + encodeURIComponent(symbols), { signal });

describe('watch stream boundary', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        stubs.getAuthoritativeSession.mockResolvedValue({ user: { id: 'viewer' } });
        stubs.getApiKey.mockResolvedValue('test-only-sentinel');
        stubs.isRateLimited.mockResolvedValue(false);
        stubs.getLiveQuotes.mockResolvedValue({ QQQI: { pc: 50 } });
        stubs.listenToTiingo.mockReturnValue(stubs.stop);
    });
    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.resetAllMocks();
    });
    it('requires a user before reading credentials or prices', async () => {
        stubs.getAuthoritativeSession.mockResolvedValue(null);
        expect((await GET(request())).status).toBe(401);
        expect(stubs.getApiKey).not.toHaveBeenCalled();
        expect(stubs.getLiveQuotes).not.toHaveBeenCalled();
    });
    it('skips unsupported symbols and missing credentials', async () => {
        expect((await GET(request(' ,BAD SYMBOL,100,EUR/USD'))).status).toBe(204);
        expect(stubs.getApiKey).not.toHaveBeenCalled();
        stubs.getApiKey.mockResolvedValue(null);
        expect((await GET(request())).status).toBe(204);
        expect(stubs.listenToTiingo).not.toHaveBeenCalled();
    });
    it('rate limits per user before opening the upstream connection', async () => {
        stubs.isRateLimited.mockResolvedValue(true);
        expect((await GET(request())).status).toBe(429);
        expect(stubs.isRateLimited).toHaveBeenCalledWith('quotes-stream:user:viewer', 60, 60);
        expect(stubs.listenToTiingo).not.toHaveBeenCalled();
        expect(stubs.getLiveQuotes).not.toHaveBeenCalled();
    });
    it('sends only the last requested price per flush, without credentials or unrelated tickers', async () => {
        const abort = new AbortController();
        const response = await GET(request('qqqi,QQQI,wrong symbol', abort.signal));
        expect(response.headers.get('Cache-Control')).toContain('no-cache');
        expect(stubs.getLiveQuotes).toHaveBeenCalledWith(['QQQI']);
        const emit = stubs.listenToTiingo.mock.calls[0][2] as (p: StreamPrice) => void;
        const reader = response.body!.getReader();
        const read = async () => new TextDecoder().decode((await reader.read()).value);
        const start = await read();
        emit({ ticker: 'SCHD', price: 30, t: 100 });
        emit({ ticker: 'QQQI', price: 51, t: 101 });
        emit({ ticker: 'QQQI', price: 52, t: 102 });
        await vi.advanceTimersByTimeAsync(1000);
        const event = await read();
        expect(JSON.parse(event.split('data: ')[1])).toEqual({ QQQI: { c: 52, pc: 50, d: 2, dp: 4, t: 102 } });
        expect(start + event).not.toContain('test-only-sentinel');
        abort.abort();
        expect((await reader.read()).done).toBe(true);
        expect(stubs.stop).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    });
    it('never timestamps malformed trade or reference rows with the current time', () => {
        expect(parseTiingoWsMessage({ messageType: 'A', data: [null, 'QQQI', 50] })).toBeNull();
        expect(parseTiingoWsMessage({ messageType: 'A', data: ['T', 'bad', 1, 'SCHD', 0, 0, 0, 0, 0, 30] })).toBeNull();
    });
});
