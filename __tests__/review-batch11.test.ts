import { describe, expect, it, vi } from 'vitest';

// Review of batch 11: findings that need no page or database of their own

const h = vi.hoisted(() => ({ calls: 0, gate: null as Promise<void> | null }));
vi.mock('@/database/mongoose', () => ({ connectToDatabase: async () => { throw new Error('no db in this test'); } }));
vi.mock('@/lib/market/daily-bars', () => ({
    getStoredSymbols: async () => { h.calls++; if (h.gate) await h.gate; return []; },
    getStoredLatest: async () => ({}),
}));

import { resetPeriodStatsState, updatePeriodStats } from '@/lib/market/period-stats';

describe('period table runs after sync-bars', () => {
    it('calls made while a full run is going share one follow-up run instead of queuing one each', async () => {
        resetPeriodStatsState();
        let open: () => void = () => {};
        h.gate = new Promise<void>((r) => { open = r; });
        // scripts/backfill-volume.mjs calls sync-bars every few seconds; each call asks for a full run
        const first = updatePeriodStats();
        await vi.waitFor(() => expect(h.calls).toBe(1));
        const runs = [first, ...Array.from({ length: 20 }, () => updatePeriodStats())];
        open();
        h.gate = null;
        await Promise.all(runs);
        expect(h.calls).toBe(2);
        // A later call runs again
        await updatePeriodStats();
        expect(h.calls).toBe(3);
    });
});
