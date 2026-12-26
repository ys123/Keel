// Local action tests. MongoMemoryServer, stub identity, no broker or quote service.
import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/cache', () => ({ revalidatePath: () => { } }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
const id = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => 'audit', requireUserIdForRead: async () => 'audit', auth: { api: { updateUser: id.update } } }));
vi.mock('@/lib/market/daily-bars', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/market/daily-bars')>(), getStoreState: async () => ({ stored: new Map(), plan: 'power' }), forgetStoredSymbols: () => { }, ensureBars: async () => undefined }));
vi.mock('@/lib/ledger/prices', () => ({ getLedgerPrices: async () => ({ prices: {} }) }));
vi.mock('@/lib/rate-limit', () => ({ isRateLimited: async () => false }));
import { ensurePortfolios } from '@/lib/portfolio';
import { importSchwabCsv, getLedger } from '@/lib/actions/ledger.actions';
import { archivePortfolio } from '@/lib/actions/portfolio.actions';
import { getOrderGuide, saveOrderSettings } from '@/lib/actions/order-settings.actions';
import { getCalendarExtras } from '@/lib/actions/calendar.actions';
import { resolveSource } from '@/lib/market/grid';
import { getGridPage } from '@/lib/actions/grid.actions';
import { readHoldingStart } from '@/lib/chart/holding-start';
import { getMarketClosures, saveMarketClosures } from '@/lib/actions/market-closures.actions';
import { saveOverviewRange, recordOverviewExpand } from '@/lib/actions/overview.actions';
import { setSecContactEmail, getSecContactEmail, getPendingEvents } from '@/lib/actions/events.actions';
import { saveWatchLayout, saveWatchTemplate, deleteWatchTemplate } from '@/lib/actions/watch-layout.actions';
import { getWatchDrawings, saveWatchDrawing, clearWatchDrawings, deleteWatchDrawing } from '@/lib/actions/watch-drawings.actions';
import { readWatchLayout, readWatchTemplates } from '@/lib/chart/watch-layout-store';
import { DEFAULT_LAYOUT } from '@/lib/chart/watch-layout';
import { addToWatchlist, removeFromWatchlist, getUserWatchlist, setWatchlistNote, isStockInWatchlist } from '@/lib/actions/watchlist.actions';
import { updateProfile } from '@/lib/actions/profile.actions';
import { getFundamentalSeries } from '@/lib/actions/fundamental-series.actions';
const user = 'audit';
const col = (name: string) => mongoose.connection.db!.collection(name);
const transact = (date: string) => importSchwabCsv('test.csv', 'Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount\n' + date + ',Buy,QQQI,Fund,1,30,,-30', 'schwab');
beforeAll(startMemoryDb, 120000);
afterAll(stopMemoryDb);
beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T20:00:00Z'));
    await clearMemoryDb();
    await ensurePortfolios(user);
});
afterEach(() => { vi.useRealTimers(); });
it('D19 calendar must not mark this week filled on a pending Wednesday while Tuesday is current', async () => {
    expect(await transact('12/23/2026')).toMatchObject({ ok: true, added: 1 });
    const g = await getOrderGuide('QQQI'), v = await getLedger('schwab');
    const cal = await getCalendarExtras('2026-12-01', '2026-12-31', ['2026-12-21']);
    expect(v.pendingEntries).toHaveLength(1);
    expect(g.filled).toBe(false);
    expect(cal.filled['2026-12-21']).toBe(false);
});
it.each(['future', 'archived'])('D20 grid and single chart must agree on %s positions', async (type) => {
    expect(await transact(type === 'future' ? '12/23/2026' : '12/21/2026')).toMatchObject({ ok: true, added: 1 });
    if (type === 'archived')
        expect(await archivePortfolio('schwab', true)).toMatchObject({ ok: true });
    const held = await resolveSource(user, { kind: 'held' }, 'power');
    const start = await readHoldingStart(user, 'QQQI');
    expect(start).toBeNull();
    expect(held.symbols).toEqual([]);
});
it('C11 calendar and current plan agree on a real executed buy', async () => {
    expect(await transact('12/21/2026')).toMatchObject({ ok: true, added: 1 });
    const g = await getOrderGuide('QQQI');
    const cal = await getCalendarExtras('2026-12-01', '2026-12-31', ['2026-12-21']);
    expect([g.filled, cal.filled['2026-12-21']]).toEqual([true, true]);
});
it('C12 empty held grid has no facts to display', async () => {
    const p = await getGridPage({ source: 'held' });
    expect(p).toMatchObject({ total: 0, cells: [] });
});
it('C13 saving a chart layout and a template preserves both and deleting the template keeps the layout', async () => {
    const l = { ...DEFAULT_LAYOUT, mode: 'single', range: '5y', line: 'price' };
    expect(await saveWatchLayout(l)).toEqual({ ok: true });
    const t = { name: 'example', range: '5y', interval: 'week', line: 'price', layers: [{ uid: 'demo1', kind: 'rsi', params: { n: 14 } }] };
    expect(await saveWatchTemplate(t)).toMatchObject({ ok: true });
    expect((await readWatchTemplates(user))[0]?.name).toBe(t.name);
    expect(await deleteWatchTemplate(t.name)).toEqual([]);
    expect(await readWatchLayout(user)).toMatchObject({ mode: 'single', range: '5y', line: 'price' });
});
it('C14 notes can be edited and removed without clearing another symbol', async () => {
    const note = (id: string, symbol: string, text: string) => ({ id, symbol, kind: 'text', basis: 'post', points: [{ time: '2026-12-21', price: 102 }], text });
    expect(await saveWatchDrawing(note('dtest01', 'AAA', 'first'))).toMatchObject({ ok: true });
    expect(await saveWatchDrawing(note('dtest01', 'AAA', 'second'))).toMatchObject({ ok: true });
    expect(await saveWatchDrawing(note('dtest02', 'BBB', 'other'))).toMatchObject({ ok: true });
    expect((await getWatchDrawings('AAA')).map(d => d.text)).toEqual(['second']);
    expect(await clearWatchDrawings('AAA')).toEqual({ ok: true, removed: 1 });
    expect(await getWatchDrawings('BBB')).toHaveLength(1);
    expect(await deleteWatchDrawing('dtest02')).toEqual({ ok: true });
});
it('C15 editing order settings does not undo a closure set in Profile', async () => {
    await saveMarketClosures(['2027-01-20', '2027-01-20']);
    await saveOrderSettings({ sym: 'AAA', closed: [] });
    expect(await getMarketClosures()).toEqual(['2027-01-20']);
});
it('C16 overview range and expand event are stored independently', async () => {
    await saveOverviewRange('3y');
    await recordOverviewExpand();
    expect(await col('user_prefs').findOne({ userId: user })).toMatchObject({ overviewRange: '3y' });
    expect(await col('behavior_events').countDocuments({ userId: user, type: 'overview_expand_on_buy_day' })).toBe(1);
});
it('C17 watchlist normalizes symbols and persists notes and removal', async () => {
    await addToWatchlist(' aaa ', 'Example');
    expect(await isStockInWatchlist('AAA')).toBe(true);
    expect(await setWatchlistNote('AAA', 'example')).toMatchObject({ ok: true });
    expect((await getUserWatchlist())[0]).toMatchObject({ symbol: 'AAA', note: 'example' });
    await removeFromWatchlist('AAA');
    expect(await getUserWatchlist()).toEqual([]);
});
it('C18 SEC contact preferences and pending events do not require live requests', async () => {
    expect(await getPendingEvents()).toEqual([]);
    expect(await setSecContactEmail('invalid')).toMatchObject({ ok: false });
    expect(await setSecContactEmail('test@example.org')).toMatchObject({ ok: true });
    expect(await getSecContactEmail()).toBe('test@example.org');
    await setSecContactEmail('');
    expect(await getSecContactEmail()).toBe('');
});
it('C19 profile name validation precedes the auth adapter and trims valid input', async () => {
    expect(await updateProfile({ name: ' ' })).toMatchObject({ success: false });
    expect(await updateProfile({ name: ' Example ' })).toMatchObject({ success: true });
    expect(id.update).toHaveBeenCalledWith(expect.objectContaining({ body: { name: 'Example' } }));
});
it('C20 missing fundamental-series symbol stops locally', async () => {
    expect(await getFundamentalSeries(null as unknown as string)).toEqual({ ok: false, reason: 'no-data' });
});
