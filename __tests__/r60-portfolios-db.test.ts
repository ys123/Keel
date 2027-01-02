// R60: user-named Portfolios against a real MongoDB. Migration leaves every record alone and runs once (B241), renaming
// shows everywhere and changes no number (B242), the order card and the 15% cap follow the role (B243), the constraints
// (B244), a new manual Portfolio (B245), delete and archive (B246).
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
let user = 'user-a';
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => user, requireUserIdForRead: async () => user }));
vi.mock('@/lib/ledger/prices', () => ({ getLedgerPrices: async (symbols: string[]) => ({ prices: Object.fromEntries(symbols.map((s) => [s, 100])) }) }));
vi.mock('@/lib/rate-limit', () => ({ isRateLimited: async () => false }));

import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import { ensurePortfolios, getPortfolios, portfolioNames, roleAccount } from '@/lib/portfolio';
import { importSchwabCsv, addManualCashFlow, addManualFill, getLedger, getLedgers } from '@/lib/actions/ledger.actions';
import { archivePortfolio, createPortfolio, deletePortfolio, exportPortfolioCsv, getPortfolioTab, updatePortfolio } from '@/lib/actions/portfolio.actions';
import { getOrderGuide } from '@/lib/actions/order-settings.actions';
import { valueLedger } from '@/lib/ledger/value';
import { parseSchwabCsv } from '@/lib/ledger/schwab-csv';
import { readStockCards } from '@/lib/stock-store';
import { DEFAULT_POLICY } from '@/lib/policy';

const col = (name: string) => mongoose.connection.db!.collection(name);

beforeAll(startMemoryDb, 120_000);
afterAll(stopMemoryDb);
beforeEach(async () => { user = 'user-a'; await clearMemoryDb(); });

const flow = (account: string, ref: string, amountCents: number, date = '2026-12-01') => ({
    userId: 'user-a', account, type: 'deposit', amountCents, postedDate: date, effectiveDate: date, action: 'Deposit', description: '', sourceRef: ref, source: 'manual',
});
const fill = (account: string, ref: string, symbol: string, qty: number, price: number, date = '2026-12-02') => ({
    userId: 'user-a', account, symbol, qty, price, feesCents: 0, amountCents: -Math.round(qty * price * 100),
    postedDate: date, effectiveDate: date, action: 'Buy', description: '', sourceRef: ref, source: 'manual',
});
async function seed() {
    // Broker-sourced rows: manual-only rows are not cash evidence without a
    // reconciled statement (B-10), which is not what these fixtures test.
    await col('ledger_cash_flows').insertMany([{ ...flow('schwab', 's1', 100_000), source: 'schwab_csv' },
        { ...flow('ibkr', 'i1', 500_000), source: 'ibkr_flex' }]);
    await col('ledger_fills').insertMany([{ ...fill('schwab', 'sf1', 'QQQI', 10, 50), source: 'schwab_csv' },
        { ...fill('ibkr', 'if1', 'NVDA', 3, 120), source: 'ibkr_flex' }]);
}
const numbers = (views: Awaited<ReturnType<typeof getLedgers>>) => views.map((v) => {
    const val = valueLedger(v.entries, { QQQI: 100, NVDA: 100 });
    return [v.account, v.holdings.positions, v.holdings.cashCents, val.totals.accountValueCents, val.totals.totalReturnCents];
});

describe('B241 migration leaves the data alone', () => {
    it('creates schwab (ETF) and ibkr (stock) once; records and their numbers are unchanged; twice = once', async () => {
        await seed();
        const before = { fills: await col('ledger_fills').find({}, { projection: { _id: 0 } }).toArray(), flows: await col('ledger_cash_flows').find({}, { projection: { _id: 0 } }).toArray() };
        // the numbers straight from the raw records, before any Portfolio exists
        const raw = (account: string) => valueLedger([
            ...before.flows.filter((f) => f.account === account).map((f) => ({ kind: 'cash', ...f })),
            ...before.fills.filter((f) => f.account === account).map((f) => ({ kind: 'fill', ...f })),
        ] as never, { QQQI: 100, NVDA: 100 }).totals.accountValueCents;
        const expected = { schwab: raw('schwab'), ibkr: raw('ibkr') };

        await Promise.all([ensurePortfolios('user-a'), ensurePortfolios('user-a'), ensurePortfolios('user-a')]);
        const views = await getLedgers();
        await ensurePortfolios('user-a');
        expect((await getPortfolios('user-a')).map((p) => [p.id, p.name, p.source, p.role])).toEqual([
            ['ibkr', 'IBKR', 'ibkr_flex', 'stock'], ['schwab', '嘉信', 'schwab_csv', 'etf'],
        ]);
        expect(await col('portfolios').countDocuments({ userId: 'user-a' })).toBe(2);
        expect(Object.fromEntries(numbers(views).map((n) => [n[0], n[3]]))).toEqual(expected);
        expect(numbers(await getLedgers())).toEqual(numbers(views));
        expect(await col('ledger_fills').find({}, { projection: { _id: 0 } }).toArray()).toEqual(before.fills);
        expect(await col('ledger_cash_flows').find({}, { projection: { _id: 0 } }).toArray()).toEqual(before.flows);
        // another user gets their own two, sees nothing of user-a
        user = 'user-b';
        expect((await getLedgers()).map((v) => [v.account, v.entries.length])).toEqual([['ibkr', 0], ['schwab', 0]]);
    });
});

describe('B242 rename', () => {
    it('the new name is shown; the numbers do not change', async () => {
        await seed();
        const before = numbers(await getLedgers());
        expect(await updatePortfolio('ibkr', { name: '  我的股票 ', source: 'ibkr_flex', role: 'stock' })).toEqual({ ok: true });
        expect((await portfolioNames('user-a')).ibkr).toBe('我的股票');
        expect((await getLedger('ibkr')).portfolio.name).toBe('我的股票');
        expect((await getPortfolioTab()).find((p) => p.id === 'ibkr')?.name).toBe('我的股票');
        expect(numbers(await getLedgers())).toEqual(before);
        expect(await col('audit_events').countDocuments({ target: 'portfolio', op: 'update', result: 'ok' })).toBe(1);
    });
    it('a blank or too long name is refused', async () => {
        await ensurePortfolios('user-a');
        expect(await updatePortfolio('ibkr', { name: '  ', source: 'ibkr_flex', role: 'stock' })).toEqual({ ok: false, error: 'name' });
        expect(await updatePortfolio('ibkr', { name: 'x'.repeat(41), source: 'ibkr_flex', role: 'stock' })).toEqual({ ok: false, error: 'name' });
    });
});

describe('B243 roles', () => {
    it('the ETF order card and the stock side follow the role, also after the two are swapped', async () => {
        await seed();
        await ensurePortfolios('user-a');
        expect(await roleAccount('user-a', 'etf')).toBe('schwab');
        expect(await roleAccount('user-a', 'stock')).toBe('ibkr');
        // the order card's cash: the ETF Portfolio's (a manual source has no import to wait for)
        expect(await updatePortfolio('schwab', { name: '嘉信', source: 'schwab_csv', role: 'record' })).toEqual({ ok: true });
        expect(await updatePortfolio('ibkr', { name: 'IBKR', source: 'ibkr_flex', role: 'etf' })).toEqual({ ok: true });
        expect(await updatePortfolio('schwab', { name: '嘉信', source: 'schwab_csv', role: 'stock' })).toEqual({ ok: true });
        expect(await roleAccount('user-a', 'etf')).toBe('ibkr');
        expect(await roleAccount('user-a', 'stock')).toBe('schwab');
        expect((await getOrderGuide('QQQI')).cashCents).toBe(500_000 - 36_000);
    });
    it('without an ETF Portfolio the order card says so', async () => {
        await ensurePortfolios('user-a');
        expect(await updatePortfolio('schwab', { name: '嘉信', source: 'schwab_csv', role: 'record' })).toEqual({ ok: true });
        expect(await roleAccount('user-a', 'etf')).toBe('__none__');
        expect((await getOrderGuide('QQQI')).noPortfolio).toBe(true);
    });
});

describe('B244 constraints', () => {
    it('a second ETF Portfolio is refused; the source is locked once there are records', async () => {
        await seed();
        expect(await createPortfolio({ name: 'Another', source: 'manual', role: 'etf' })).toEqual({ ok: false, error: 'roleTaken' });
        expect(await createPortfolio({ name: 'Another', source: 'manual', role: 'stock' })).toEqual({ ok: false, error: 'roleTaken' });
        expect(await updatePortfolio('schwab', { name: '嘉信', source: 'manual', role: 'etf' })).toEqual({ ok: false, error: 'sourceLocked' });
        expect(await createPortfolio({ name: 'x', source: 'nonsense' as never, role: 'record' })).toEqual({ ok: false, error: 'invalid' });
        // an empty one can change its source
        const r = await createPortfolio({ name: 'Empty', source: 'manual', role: 'record' });
        expect(r.ok).toBe(true);
        expect(await updatePortfolio((r as { id: string }).id, { name: 'Empty', source: 'schwab_csv', role: 'record' })).toEqual({ ok: true });
        // bringing back an archived ETF Portfolio while another is the ETF one is refused
        expect(await updatePortfolio('schwab', { name: '嘉信', source: 'schwab_csv', role: 'record' })).toEqual({ ok: true });
        expect(await archivePortfolio('schwab', true)).toEqual({ ok: true });
        expect(await updatePortfolio('ibkr', { name: 'IBKR', source: 'ibkr_flex', role: 'etf' })).toEqual({ ok: true });
        expect(await archivePortfolio('schwab', false)).toEqual({ ok: true }); // a record one: fine
    });
});

describe('B245 a new manual Portfolio', () => {
    it('a deposit and a buy show on its card and in the total; the order card does not change', async () => {
        await seed();
        const guide = (await getOrderGuide('QQQI')).cashCents;
        const r = await createPortfolio({ name: '老账户', source: 'manual', role: 'record' });
        expect(r.ok).toBe(true);
        const id = (r as { id: string }).id;
        expect(await addManualCashFlow({ date: '2026-12-03', type: 'deposit', amount: '1000.00', account: id })).toEqual({ ok: true });
        expect(await addManualFill({ date: '2026-12-04', symbol: 'VOO', qty: 1, price: 400, fees: '', account: id })).toEqual({ ok: true });
        const views = await getLedgers();
        expect(views.map((v) => v.account)).toEqual(['ibkr', 'schwab', id]);
        const mine = views.find((v) => v.account === id)!;
        expect(mine.holdings).toMatchObject({ positions: { VOO: 1 }, cashCents: 60_000 });
        expect(mine.portfolio).toMatchObject({ name: '老账户', source: 'manual', role: 'record' });
        const row = (await getPortfolioTab()).find((p) => p.id === id)!;
        expect([row.cashCents, row.accountValueCents, row.records]).toEqual([60_000, 70_000, 2]);
        expect((await getOrderGuide('QQQI')).cashCents).toBe(guide);
        // an unknown account is refused, not written
        expect(await addManualCashFlow({ date: '2026-12-03', type: 'deposit', amount: '1.00', account: 'nope' })).toMatchObject({ ok: false });
        expect(await col('ledger_cash_flows').countDocuments({ account: 'nope' })).toBe(0);
    });
});

describe('B246 delete and archive', () => {
    it('an empty Portfolio goes at once; one with records needs its name, the CSV holds them, then they are gone', async () => {
        await seed();
        const empty = await createPortfolio({ name: 'Empty', source: 'manual', role: 'record' });
        expect(await deletePortfolio((empty as { id: string }).id)).toEqual({ ok: true, removed: 0 });

        const csv = await exportPortfolioCsv('schwab');
        expect(csv.ok).toBe(true);
        const lines = (csv as { csv: string }).csv.trim().split('\r\n');
        expect(lines[0]).toMatch(/^kind,postedDate,effectiveDate,symbol/);
        expect(lines.slice(1).map((l) => l.split(',')[0]).sort()).toEqual(['cash_flow', 'fill']);
        expect(await deletePortfolio('schwab')).toEqual({ ok: false, error: 'confirm' });
        expect(await deletePortfolio('schwab', 'wrong')).toEqual({ ok: false, error: 'confirm' });
        expect(await deletePortfolio('schwab', '嘉信')).toEqual({ ok: true, removed: 2 });
        expect(await col('ledger_fills').countDocuments({ account: 'schwab' })).toBe(0);
        expect(await col('ledger_fills').countDocuments({ account: 'ibkr' })).toBe(1);
        // the migration does not bring it back
        expect((await getLedgers()).map((v) => v.account)).toEqual(['ibkr']);
        expect(await col('audit_events').countDocuments({ target: 'portfolio', op: 'delete', result: 'ok' })).toBe(2);
    });
    it('a Portfolio an IBKR Flex connection pulls into cannot be deleted', async () => {
        await ensurePortfolios('user-a');
        await col('ibkr_connections').insertOne({ userId: 'user-a', portfolioId: 'ibkr' });
        expect(await deletePortfolio('ibkr', 'IBKR')).toEqual({ ok: false, error: 'hasConnection' });
        expect(await updatePortfolio('ibkr', { name: 'IBKR', source: 'manual', role: 'stock' })).toEqual({ ok: false, error: 'hasConnection' });
    });
    it('archived: hidden from the ledger and the totals, the records stay', async () => {
        await seed();
        expect(await archivePortfolio('ibkr', true)).toEqual({ ok: true });
        expect((await getLedgers()).map((v) => v.account)).toEqual(['schwab']);
        expect(await col('ledger_fills').countDocuments({ account: 'ibkr' })).toBe(1);
        expect((await getPortfolioTab()).find((p) => p.id === 'ibkr')?.archivedAt).not.toBeNull();
        expect(await roleAccount('user-a', 'stock')).toBe('__none__');
        expect(await archivePortfolio('ibkr', false)).toEqual({ ok: true });
        expect((await getLedgers()).map((v) => v.account)).toEqual(['ibkr', 'schwab']);
    });
    it('after the last one is deleted none come back (the migration ran once)', async () => {
        await ensurePortfolios('user-a');
        expect(await deletePortfolio('ibkr')).toEqual({ ok: true, removed: 0 });
        expect(await deletePortfolio('schwab')).toEqual({ ok: true, removed: 0 });
        expect(await getPortfolios('user-a')).toEqual([]);
        await ensurePortfolios('user-a');
        expect(await col('portfolios').countDocuments({ userId: 'user-a' })).toBe(0);
        expect(await roleAccount('user-a', 'etf')).toBe('__none__');
        // a user migrated before the marker existed (two Portfolios, no marker row) is covered by the delete itself
        user = 'user-b';
        await col('portfolios').insertOne({ userId: 'user-b', id: 'schwab', name: '嘉信', source: 'schwab_csv', role: 'etf', currency: 'USD', order: 1, archivedAt: null });
        expect(await deletePortfolio('schwab')).toEqual({ ok: true, removed: 0 });
        expect(await getPortfolios('user-b')).toEqual([]);
    });
    it('deleting the migrated ETF Portfolio also removes the imports saved before R10 (no account)', async () => {
        await ensurePortfolios('user-a');
        await col('ledger_imports').insertMany([
            { userId: 'user-a', source: 'schwab_csv', fileName: 'old.csv', fileSha256: 'a', added: 1, skipped: 0, warnings: [], createdAt: new Date() },
            { userId: 'user-a', account: 'ibkr', source: 'ibkr_flex', fileName: 'x.xml', fileSha256: 'b', added: 1, skipped: 0, warnings: [], createdAt: new Date() },
        ]);
        expect(await deletePortfolio('schwab')).toMatchObject({ ok: true });
        expect(await col('ledger_imports').countDocuments({ userId: 'user-a' })).toBe(1);
        expect(await col('ledger_imports').countDocuments({ userId: 'user-a', account: 'ibkr' })).toBe(1);
    });
    it('the IBKR Flex Portfolio the pulls go to is protected even when it is not the migrated one', async () => {
        await ensurePortfolios('user-a');
        expect(await deletePortfolio('ibkr')).toEqual({ ok: true, removed: 0 });
        const r = await createPortfolio({ name: 'IB 2', source: 'ibkr_flex', role: 'stock' });
        const id = (r as { id: string }).id;
        await col('ibkr_connections').insertOne({ userId: 'user-a' });
        expect(await deletePortfolio(id)).toEqual({ ok: false, error: 'hasConnection' });
        expect((await getPortfolioTab()).find((p) => p.id === id)?.connected).toBe(true);
    });
    it('the CSV export quotes a cell that only looks like a number ("-2+3+cmd|...") so a spreadsheet does not run it', async () => {
        await ensurePortfolios('user-a');
        await col('ledger_cash_flows').insertOne({ ...flow('schwab', 'evil', -100), description: "-2+3+cmd|' /C calc'!A0" });
        const csv = (await exportPortfolioCsv('schwab')) as { csv: string };
        expect(csv.csv).toContain("'-2+3+cmd|' /C calc'!A0");
        expect(csv.csv).toContain(',-100,');
    });
    it('another user cannot touch user-a’s Portfolios', async () => {
        const r = await createPortfolio({ name: 'Mine', source: 'manual', role: 'record' });
        user = 'user-b';
        const id = (r as { id: string }).id;
        expect(await deletePortfolio(id)).toEqual({ ok: false, error: 'notFound' });
        expect(await updatePortfolio(id, { name: 'x', source: 'manual', role: 'record' })).toEqual({ ok: false, error: 'notFound' });
        expect(await exportPortfolioCsv(id)).toEqual({ ok: false, error: 'notFound' });
    });
});

describe('portfolio dividend settings', () => {
    it('defaults to cash, validates mode and role, isolates user preferences and exports the tag', async () => {
        await ensurePortfolios('user-a');
        const base = { name: 'ETF', source: 'schwab_csv', role: 'etf' };
        expect((await getPortfolios('user-a')).find(p => p.id === 'schwab')?.reinvestmentMode).toBe('cash');
        expect(await updatePortfolio('schwab', { ...base, reinvestmentMode: 'constructor' })).toEqual({ ok: false, error: 'invalid' });
        expect(await updatePortfolio('schwab', { ...base, role: 'record', reinvestmentMode: 'dca' })).toEqual({ ok: false, error: 'invalid' });
        expect(await updatePortfolio('schwab', { ...base, reinvestmentMode: 'dca' })).toEqual({ ok: true });
        expect((await getPortfolios('user-a')).find(p => p.id === 'schwab')?.reinvestmentMode).toBe('dca');
        await addManualFill({ date: '2026-12-08', symbol: 'QQQI', qty: 1.4, price: 50, fees: '', reinvestment: true, account: 'schwab' });
        const result = await exportPortfolioCsv('schwab');
        expect(result.ok && result.csv).toContain('reinvestment');
        expect(result.ok && result.csv).toContain(',true');
        user = 'user-b';
        expect((await getPortfolios('user-b')).find(p => p.id === 'schwab')?.reinvestmentMode).toBe('cash');
        const other = await exportPortfolioCsv('schwab');
        expect(other.ok && other.csv).not.toContain(',true');
    });
});

describe('ETF rollover settings', () => {
    it('defaults off, keeps user scope, rejects invalid preferences and clears the reserve on role change', async () => {
        await ensurePortfolios('user-a');
        const base = { name: 'ETF', source: 'schwab_csv', role: 'etf' };
        const current = async () => (await getPortfolios(user)).find(p => p.id === 'schwab');
        expect(await current()).toMatchObject({ rolloverMode: 'off', cashReserveCents: 0 });
        for (const bad of [{ rolloverMode: 'constructor' }, { rolloverMode: ['all'] }, { cashReserveCents: -1 },
            { cashReserveCents: 1.25 }, { cashReserveCents: '500' }, { cashReserveCents: Number.MAX_SAFE_INTEGER },
            { role: 'record', rolloverMode: 'principal' }]) {
            expect(await updatePortfolio('schwab', { ...base, ...bad })).toMatchObject({ ok: false, error: 'invalid' });
        }
        expect(await updatePortfolio('schwab', { ...base, rolloverMode: 'all', cashReserveCents: 1250 })).toEqual({ ok: true });
        await updatePortfolio('schwab', { ...base, name: 'Renamed' });
        expect(await current()).toMatchObject({ rolloverMode: 'all', cashReserveCents: 1250 });
        user = 'user-b';
        expect(await current()).toMatchObject({ rolloverMode: 'off', cashReserveCents: 0 });
        user = 'user-a';
        await updatePortfolio('schwab', { ...base, role: 'record' });
        expect(await current()).toMatchObject({ rolloverMode: 'off', cashReserveCents: 0 });
    });
});

describe('portfolio cash consistency', () => {
    const csv = ['Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount',
        '01/02/2025,MoneyLink Transfer,,Transfer,,,,100',
        '01/03/2025,Buy,AAA,Fund,1,30,,-30'].join('\n');
    it('scopes both row types to each Schwab portfolio, including concurrent repeat uploads', async () => {
        await ensurePortfolios(user);
        const other = await createPortfolio({ name: 'Second', role: 'record', source: 'schwab_csv' });
        if (!other.ok) throw Error('missing portfolio');
        const ids = ['schwab', other.id];
        const imports = await Promise.all([...ids, ...ids].map(id => importSchwabCsv('same.csv', csv, id)));
        expect(imports.reduce((sum, r) => sum + (r.ok ? r.added : -1), 0)).toBe(4);
        for (const id of ids) {
            expect((await getLedger(id)).holdings).toEqual({ positions: { AAA: 1 }, cashCents: 7000 });
            expect(await importSchwabCsv('again.csv', csv, id)).toMatchObject({ added: 0, skipped: 2 });
        }
    });
    it('recognizes old unscoped row identifiers only in the portfolio that owns them', async () => {
        await ensurePortfolios(user);
        const other = await createPortfolio({ name: 'Second', role: 'record', source: 'schwab_csv' });
        const parsed = parseSchwabCsv(csv);
        if (!parsed.ok || !other.ok) throw Error('fixture');
        for (const row of parsed.rows) await col(row.kind === 'fill' ? 'ledger_fills' : 'ledger_cash_flows')
            .insertOne({ ...row, userId: user, account: other.id });
        expect(await importSchwabCsv('old.csv', csv, other.id)).toMatchObject({ added: 0, skipped: 2 });
        expect(await importSchwabCsv('new.csv', csv, 'schwab')).toMatchObject({ added: 2, skipped: 0 });
        expect((await getLedger(other.id)).holdings.cashCents).toBe(7000);
    });
    it('keeps pending rows visible and exportable without changing the current snapshot or order cash', async () => {
        await ensurePortfolios(user);
        const future = '2099-01-02';
        await col('ledger_cash_flows').insertMany([{ ...flow('schwab', 'now', 10000, '2025-01-01'), source: 'schwab_csv' },
            flow('schwab', 'pending', 20000, future), { ...flow('schwab', 'late', 30000, '2025-01-02'), postedDate: future }]);
        await col('ledger_fills').insertOne(fill('schwab', 'later', 'AAA', 1, 20, future));
        const v = await getLedger('schwab');
        expect(v.holdings).toEqual({ cashCents: 10000, positions: {} });
        expect(v.entries).toHaveLength(1);
        expect(v.pendingEntries).toHaveLength(3);
        expect((await getOrderGuide('AAA')).cashCents).toBe(10000);
        expect((await getPortfolioTab()).find(p => p.id === 'schwab')).toMatchObject({ records: 4, cashCents: 10000 });
        const exportResult = await exportPortfolioCsv('schwab');
        expect(exportResult.ok && exportResult.csv).toContain(future);
        expect(await addManualCashFlow({ date: future, type: 'deposit', amount: '1' })).toMatchObject({ error: 'invalid' });
        expect(await addManualFill({ date: future, symbol: 'AAA', qty: 1, price: 10, fees: '' })).toMatchObject({ error: 'invalid' });
        expect(await addManualCashFlow({ date: '2025-02-29', type: 'deposit', amount: '1' })).toMatchObject({ error: 'invalid' });
    });
    it('totals only the active stock portfolio, requires a fresh import and honors its reserve', async () => {
        const now = new Date('2026-12-16T16:00Z');
        const start = new Date('2026-12-01T16:00Z');
        await ensurePortfolios(user);
        const plans = ['AAA', 'BBB'].map(symbol => ({ symbol, lossBudgetCents: 20000, totalBuys: 4, startWeek: '2026-12-14' }));
        await col('policy_versions').insertOne({ userId: user, version: 1, createdAt: start, effectiveAt: start, settings: { ...DEFAULT_POLICY, stockPlans: plans } });
        await col('decisions').insertMany(plans.map(({ symbol }) => ({ userId: user, symbol, createdAt: start, version: 1 })));
        await col('ledger_cash_flows').insertMany([{ ...flow('ibkr', 'i', 21000), source: 'ibkr_flex' }, flow('schwab', 's', 100000), { ...flow('ibkr', 'z', 90000), userId: 'user-b' }]);
        const read = () => readStockCards(user, now, false);
        expect((await read()).map(c => c.funding?.blocked)).toEqual(['unknown', 'unknown']);
        await col('ledger_imports').insertOne({ userId: user, account: 'ibkr', source: 'ibkr_flex', createdAt: start });
        expect((await read()).map(c => c.funding?.blocked)).toEqual([null, null]);
        expect(await updatePortfolio('ibkr', { role: 'stock', source: 'ibkr_flex', name: 'Stocks', cashReserveCents: 6000 })).toEqual({ ok: true });
        for (const card of await read()) expect(card.funding).toMatchObject({ available: 15000, required: 20000, blocked: 'short' });
    });
});
