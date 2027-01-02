import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'user-a', requireUserIdForRead: async () => 'user-a' }));
vi.mock('@/lib/chart/store', () => ({ readWithholding: async () => 0.3 }));

import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { getReviewProtocol, syncProtocolSnapshot } from '@/lib/review/protocol-store';
import { PROTOCOL, PROTOCOL_VERSION } from '@/lib/review/protocol';

beforeAll(startMemoryDb, 120_000);
afterAll(stopMemoryDb);
beforeEach(clearMemoryDb);

describe('protocol snapshots (B163)', () => {
    it('a user who had v1 gets the next version when a constant changes; both are listed (R55: the markup window)', async () => {
        const v1Constants = Object.fromEntries(Object.entries(PROTOCOL).filter(([k]) => k !== 'version' && k !== 'markupWindow'));
        const v1 = await syncProtocolSnapshot('user-a', v1Constants, new Date('2026-12-10T12:00:00Z'));
        expect(v1.map((v) => v.version)).toEqual([1]);
        expect(v1[0].constants.reviewDate).toBe('2027-06-07');
        // a second page load changes nothing
        expect((await syncProtocolSnapshot('user-a', v1Constants)).map((v) => v.version)).toEqual([1]);

        const both = await syncProtocolSnapshot('user-a', PROTOCOL, new Date('2026-12-14T12:00:00Z'));
        // L6-08: the snapshot takes the protocol's own version number, even when versions were skipped
        expect(both.map((v) => [v.version, v.at.slice(0, 10), v.changed])).toEqual([[1, '2026-12-10', []], [PROTOCOL_VERSION, '2026-12-14', ['markupWindow', 'version']]]);
        expect(both[1].constants.markupWindow).toMatchObject({ before: 60, since: '2026-12-14' });
        // a later change without a version bump counts on from the last snapshot
        const later = await syncProtocolSnapshot('user-a', { ...PROTOCOL, idleDaysLimit: 10 }, new Date('2027-01-05T12:00:00Z'));
        expect(later.map((v) => [v.version, v.changed])).toEqual([[1, []], [PROTOCOL_VERSION, ['markupWindow', 'version']], [PROTOCOL_VERSION + 1, ['idleDaysLimit']]]);
        // a user with no snapshot yet starts at the protocol's own version
        expect((await syncProtocolSnapshot('user-b', PROTOCOL)).map((v) => v.version)).toEqual([PROTOCOL_VERSION]);
    });

    it('two loads at once still give one snapshot', async () => {
        await Promise.all([syncProtocolSnapshot('user-a'), syncProtocolSnapshot('user-a'), syncProtocolSnapshot('user-a')]);
        expect((await syncProtocolSnapshot('user-a')).map((v) => v.version)).toEqual([PROTOCOL_VERSION]);
    });

    it('the panel view: six questions (R56 adds limitNet), the ledger withholding rate against the setting', async () => {
        const view = await getReviewProtocol({
            cycles: null, behavior: null,
            annual: { valuationDate: '2026-12-09', scopes: ['schwab', 'ibkr', 'all'], names: {}, sinceOpen: { schwab: null, ibkr: null, all: null }, years: [
                { distributionsGrossCents: 10_000, withheldCents: 0 }, { distributionsGrossCents: 10_000, withheldCents: 0 },
            ] as never },
        });
        expect(view.questions.map((q) => q.id)).toEqual(['timing', 'splitVsLump', 'focus', 'withholding', 'idle', 'limitNet']);
        const w = view.questions[3];
        expect(w.id === 'withholding' && [w.actual, w.setting, w.status]).toEqual([0, 0.3, 'met']);
        expect(view.versions).toHaveLength(1);
    });
});
