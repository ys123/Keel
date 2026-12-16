import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { confirmCandidate, proposeCandidates, rejectCandidate, validCandidate, type CalendarEntry, type EventStore } from '@/lib/events/candidates';
import { lockupFromProspectus, nasdaq100Changes } from '@/lib/events/parse';
import { resetSecSlots, secFetch, secSlot, secUserAgent, SEC_MAX_PER_SECOND } from '@/lib/events/sec';
import type { EventCandidate, EventCandidateInput } from '@/lib/events/types';

type Row = EventCandidate & { userId: string };
function memoryStore() {
    const rows: Row[] = [];
    const cal: (CalendarEntry & { userId: string })[] = [];
    const key = (r: { userId: string } & EventCandidateInput) => [r.userId, r.symbol, r.type, r.date, r.url].join('|');
    const store: EventStore = {
        async insertIfNew(userId, c, createdAt) {
            if (rows.some((r) => key(r) === key({ userId, ...c }))) return false;
            rows.push({ ...c, userId, id: String(rows.length + 1), status: 'proposed', createdAt: createdAt.toISOString() });
            return true;
        },
        async list(userId, status) { return rows.filter((r) => r.userId === userId && r.status === status); },
        async get(userId, id) { return rows.find((r) => r.userId === userId && r.id === id) ?? null; },
        async decide(userId, id, status) {
            const r = rows.find((x) => x.userId === userId && x.id === id && x.status === 'proposed');
            if (!r) return false;
            r.status = status;
            return true;
        },
        async addToCalendar(userId, e) { cal.push({ ...e, userId }); },
        async calendar(userId) { return cal.filter((c) => c.userId === userId); },
    };
    return { store, rows, cal };
}

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures/events', name), 'utf8');
const ARM = lockupFromProspectus(fixture('arm-424b4-excerpt.txt'), 'ARM', 'https://www.sec.gov/Archives/edgar/data/1973239/000119312523235320/d550931d424b4.htm');
const NDX = nasdaq100Changes(fixture('nasdaq-100-2025-annual.txt'), 'https://www.nasdaq.com/press-release/annual-changes-nasdaq-100-indexr-2025-12-13');

describe('event candidates (A14, B7)', () => {
    it('does not save a candidate without its original sentence', async () => {
        const { store, rows } = memoryStore();
        const res = await proposeCandidates(store, 'u1', [{ ...ARM[0], quote: '  ' }, { ...ARM[0], url: 'javascript:alert(1)' }, { ...ARM[0], date: '2024-13-40' }]);
        expect(res).toEqual({ added: 0, skipped: 3 });
        expect(rows).toHaveLength(0);
        expect(validCandidate(ARM[0])).toEqual(ARM[0]);
    });

    it('keeps unconfirmed candidates out of the calendar and puts confirmed ones in with the quote and link', async () => {
        const { store } = memoryStore();
        await proposeCandidates(store, 'u1', [...ARM, ...NDX]);
        expect(await store.list('u1', 'proposed')).toHaveLength(13);
        expect(await store.calendar('u1')).toEqual([]);
        const arm = (await store.list('u1', 'proposed')).find((c) => c.symbol === 'ARM')!;
        expect(await confirmCandidate(store, 'u1', arm.id)).toBe(true);
        const cal = await store.calendar('u1');
        expect(cal).toHaveLength(1);
        expect(cal[0]).toMatchObject({ symbol: 'ARM', type: 'lockup_expiry', date: '2024-03-11', quote: ARM[0].quote, url: ARM[0].url, candidateId: arm.id });
        expect(await confirmCandidate(store, 'u1', arm.id)).toBe(false); // only once
        expect(await store.calendar('u1')).toHaveLength(1);
    });

    it('never proposes a rejected event again', async () => {
        const { store } = memoryStore();
        await proposeCandidates(store, 'u1', NDX);
        const wdc = (await store.list('u1', 'proposed')).find((c) => c.symbol === 'WDC')!;
        expect(await rejectCandidate(store, 'u1', wdc.id)).toBe(true);
        const again = await proposeCandidates(store, 'u1', NDX);
        expect(again).toEqual({ added: 0, skipped: 12 });
        expect((await store.list('u1', 'proposed')).map((c) => c.symbol)).not.toContain('WDC');
        expect(await confirmCandidate(store, 'u1', wdc.id)).toBe(false);
        expect(await store.calendar('u1')).toEqual([]);
    });

    it("does not touch another user's candidates", async () => {
        const { store } = memoryStore();
        await proposeCandidates(store, 'u1', ARM);
        const [arm] = await store.list('u1', 'proposed');
        expect(await confirmCandidate(store, 'u2', arm.id)).toBe(false);
        expect(await rejectCandidate(store, 'u2', arm.id)).toBe(false);
        expect(await proposeCandidates(store, 'u2', ARM)).toEqual({ added: 1, skipped: 0 });
    });
});

describe('SEC client', () => {
    afterEach(() => {
        resetSecSlots();
        vi.unstubAllGlobals();
    });

    it('names the contact from the setting and makes no request without one', async () => {
        expect(secUserAgent('me@example.org')).toBe('Keel (self-hosted) me@example.org');
        expect(secUserAgent('')).toBeNull();
        expect(secUserAgent('not an email')).toBeNull();
        const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        expect(await secFetch('https://data.sec.gov/submissions/CIK0001973239.json', '')).toBeNull();
        expect(await secFetch('https://example.com/x.json', 'me@example.org')).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
        await secFetch('https://data.sec.gov/submissions/CIK0001973239.json', 'me@example.org');
        expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({ 'User-Agent': 'Keel (self-hosted) me@example.org' });
    });

    it('starts at most 10 requests in any second', async () => {
        let t = 0;
        const waits: number[] = [];
        const now = () => t;
        const sleep = async (ms: number) => { waits.push(ms); t += ms; };
        const starts: number[] = [];
        for (let i = 0; i < 25; i++) { await secSlot(now, sleep); starts.push(t); }
        for (let i = SEC_MAX_PER_SECOND; i < starts.length; i++) expect(starts[i] - starts[i - SEC_MAX_PER_SECOND]).toBeGreaterThanOrEqual(1000);
        expect(starts.at(-1)).toBeGreaterThanOrEqual(2000);
    });
});
