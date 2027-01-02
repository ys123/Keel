// R45: integration tests for lib/actions/ledger.actions and lib/ledger/store against a real MongoDB
// (mongodb-memory-server-core): imports, manual entries (a sell needs a reason), action rules, statements and
// reconciliation, and a file imported twice at the same moment.
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/mongoose', async () => (await import('./helpers/memory-db')).mongooseModuleMock());
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
let user = 'user-a';
vi.mock('@/lib/better-auth/auth', () => ({ requireUserId: async () => user, requireUserIdForRead: async () => user }));

import { clearMemoryDb, startMemoryDb, stopMemoryDb } from './helpers/memory-db';
import {
    addManualCashFlow, addManualFill, deleteActionRule, deleteManualEntry, getLedger, getLedgerSummary, importSchwabCsv,
    saveStatement, setActionRule,
} from '@/lib/actions/ledger.actions';
import { readHoldingStart } from '@/lib/chart/holding-start';
import { nowInNewYork, addDays } from '@/lib/nyse-calendar';
import { writeImport, writeStatement } from '@/lib/ledger/store';
import { parseSchwabCsv } from '@/lib/ledger/schwab-csv';

const SAMPLE = readFileSync(`${__dirname}/fixtures/schwab-history-synthetic.csv`, 'utf8');
const col = (name: string) => mongoose.connection.db!.collection(name);

beforeAll(startMemoryDb, 120_000);
afterAll(stopMemoryDb);
beforeEach(async () => { user = 'user-a'; await clearMemoryDb(); });

describe('Schwab CSV import', () => {
    it('imports, then the same file again adds nothing; holdings and cash match requirements §11', async () => {
        const first = await importSchwabCsv('history.csv', SAMPLE);
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        expect(first.added).toBeGreaterThan(0);
        const again = await importSchwabCsv('history.csv', SAMPLE);
        expect(again).toMatchObject({ ok: true, added: 0, skipped: first.added });
        const v = await getLedger('schwab');
        expect(v.holdings.positions).toEqual({ QQQI: 11.77 });
        expect(v.holdings.cashCents).toBe(654);
        expect(v.lastImport).toMatchObject({ fileName: 'history.csv', added: 0 });
        // another user sees none of it
        user = 'user-b';
        expect((await getLedger('schwab')).entries).toEqual([]);
    });

    it('refuses an oversized file, a file without the header, and stops on an unknown Action until it is classified', async () => {
        expect(await importSchwabCsv('big.csv', 'x'.repeat(2_000_001))).toEqual({ ok: false, error: 'tooLarge' });
        expect(await importSchwabCsv('x.csv', 'just,some,text\n1,2,3')).toEqual({ ok: false, error: 'noHeader' });
        const odd = SAMPLE.replace('"Wire Received"', '"Mystery Credit"');
        const r = await importSchwabCsv('odd.csv', odd);
        expect(r).toMatchObject({ ok: false, error: 'unknownActions' });
        expect(r.ok === false && 'unknown' in r && r.unknown?.map((u) => u.action)).toEqual(['Mystery Credit']);
        expect(await setActionRule('Mystery Credit', 'deposit')).toEqual({ ok: true });
        expect((await importSchwabCsv('odd.csv', odd)).ok).toBe(true);
        expect((await getLedger('schwab')).rules).toEqual([{ action: 'Mystery Credit', type: 'deposit' }]);
        expect(await deleteActionRule('Mystery Credit')).toEqual({ ok: true });
        expect((await getLedger('schwab')).rules).toEqual([]);
    });

    it('action rules: Buy and Sell, blanks and unknown types are refused', async () => {
        for (const [a, t] of [['Buy', 'deposit'], ['Sell', 'other'], ['', 'deposit'], ['X', 'nonsense']]) {
            expect(await setActionRule(a, t)).toEqual({ ok: false, error: 'invalid' });
        }
    });
});

describe('manual entries', () => {
    it('the holding range only reads a first buy belonging to the authenticated user', async () => {
        const date = addDays(nowInNewYork().date, -2);
        expect(await addManualFill({ date, symbol: 'VOO', qty: 2, price: 100, fees: '' })).toEqual({ ok: true });
        expect(await readHoldingStart('user-a', 'VOO')).toBe(date);
        expect(await readHoldingStart('user-b', 'VOO')).toBeNull();
        expect(await readHoldingStart('user-a', 'QQQ')).toBeNull();
    });
    it('a buy is booked as negative cash with fees; a sell needs a reason', async () => {
        expect(await addManualFill({ date: '2026-12-01', symbol: 'qqqi', qty: 2, price: 50, fees: '1.00' })).toEqual({ ok: true });
        expect(await addManualFill({ date: '2026-12-02', symbol: 'QQQI', qty: -1, price: 51, fees: '' })).toEqual({ ok: false, error: 'invalid' });
        expect(await addManualFill({ date: '2026-12-02', symbol: 'QQQI', qty: -1, price: 51, fees: '', note: 'rebalance' })).toEqual({ ok: true });
        const fills = await col('ledger_fills').find({}).sort({ effectiveDate: 1 }).toArray();
        expect(fills.map((f) => [f.symbol, f.qty, f.amountCents, f.feesCents, f.action, f.note ?? null])).toEqual([
            ['QQQI', 2, -10_100, 100, 'Buy', null],
            ['QQQI', -1, 5_100, 0, 'Sell', 'rebalance'],
        ]);
    });

    it('refuses bad dates, symbols, quantities, prices and fees', async () => {
        const base = { date: '2026-12-01', symbol: 'QQQI', qty: 1, price: 50, fees: '' };
        for (const bad of [{ date: '12/01/2026' }, { symbol: 'qq qi' }, { qty: 0 }, { qty: Number.NaN }, { price: 0 }, { price: -1 }, { fees: 'abc' }]) {
            expect(await addManualFill({ ...base, ...bad })).toEqual({ ok: false, error: 'invalid' });
        }
        expect(await col('ledger_fills').countDocuments()).toBe(0);
    });

    it('cash flows: deposit and distribution; zero, bad type or bad symbol refused; only manual rows can be deleted', async () => {
        expect(await addManualCashFlow({ date: '2026-12-01', type: 'deposit', amount: '500.00' })).toEqual({ ok: true });
        expect(await addManualCashFlow({ date: '2026-12-03', type: 'distribution', amount: '1.20', symbol: 'qqqi', note: 'Dec' })).toEqual({ ok: true });
        expect(await addManualCashFlow({ date: '2026-12-03', type: 'deposit', amount: '0' })).toEqual({ ok: false, error: 'invalid' });
        expect(await addManualCashFlow({ date: '2026-12-03', type: 'gift', amount: '1' })).toEqual({ ok: false, error: 'invalid' });
        expect(await addManualCashFlow({ date: '2026-12-03', type: 'other', amount: '1', symbol: '!!' })).toEqual({ ok: false, error: 'invalid' });
        const v = await getLedger('schwab');
        expect(v.holdings.cashCents).toBe(50_120);
        const dist = v.entries.find((e) => e.kind === 'cash_flow' && e.type === 'distribution')!;
        expect(dist).toMatchObject({ symbol: 'QQQI', amountCents: 120 });

        // an imported row is never deleted from here, and another user's manual row is not found
        await importSchwabCsv('history.csv', SAMPLE);
        const imported = (await getLedger('schwab')).entries.find((e) => e.source === 'schwab_csv')!;
        expect(await deleteManualEntry(imported.kind, imported.id)).toEqual({ ok: false, error: 'notFound' });
        expect(await deleteManualEntry('invalid' as 'cash_flow', dist.id)).toEqual({ ok: false, error: 'notFound' });
        expect(await deleteManualEntry('cash_flow', 'not-an-id')).toEqual({ ok: false, error: 'notFound' });
        user = 'user-b';
        expect(await deleteManualEntry('cash_flow', dist.id)).toEqual({ ok: false, error: 'notFound' });
        user = 'user-a';
        expect(await deleteManualEntry('cash_flow', dist.id)).toEqual({ ok: true });
        expect((await getLedger('schwab')).entries.some((e) => e.id === dist.id)).toBe(false);
    });
});

describe('statements and reconciliation', () => {
    it('import alone and a failed, old or current matching statement are not interchangeable', async () => {
        const today = nowInNewYork().date;
        const account = (await getLedger('schwab')).account;
        // synthetic statement with zero activity: no time-sensitive fixture requirements
        await writeImport('user-a', { account, source: 'schwab_csv', fileName: 'empty.csv', text: '', rows: [], warnings: [] });
        let view = await getLedger('schwab');
        expect(view.reconciledThisMonth).toBe(false);
        expect(view.reconcile).toBeNull();
        await writeStatement('user-a', account, 'manual', { asOf: addDays(today.slice(0, 7) + '-01', -1), positions: {}, cashCents: 0 });
        view = await getLedger('schwab');
        expect(view.reconcile?.ok).toBe(true);
        expect(view.reconciledThisMonth).toBe(false);
        await writeStatement('user-a', account, 'manual', { asOf: today, positions: {}, cashCents: 100 });
        expect((await getLedger('schwab')).reconciledThisMonth).toBe(false);
        await writeStatement('user-a', account, 'manual', { asOf: today, positions: {}, cashCents: 0 });
        expect((await getLedger('schwab')).reconciledThisMonth).toBe(true);
    });
    it('a matching statement reconciles; a wrong one does not; the Profile summary follows the latest', async () => {
        await importSchwabCsv('history.csv', SAMPLE);
        expect(await saveStatement({ asOf: '2026-11-30', cash: '6.54', positions: [{ symbol: 'qqqi', qty: '11.77' }] })).toEqual({ ok: true });
        let v = await getLedger('schwab');
        expect(v.reconcile?.ok).toBe(true);
        expect(await getLedgerSummary()).toMatchObject({ reconciled: true, lastReconciledAsOf: '2026-11-30' });

        expect(await saveStatement({ asOf: '2026-12-01', cash: '6.00', positions: [{ symbol: 'QQQI', qty: '12' }] })).toEqual({ ok: true });
        v = await getLedger('schwab');
        expect(v.reconcile?.ok).toBe(false);
        expect(v.reconcile?.positions).toEqual([{ symbol: 'QQQI', ledger: 11.77, statement: 12, diff: -0.23 }]);
        expect(v.reconcile?.cash.diff).toBe(54);
        expect(v.history.map((h) => [h.asOf, h.ok])).toEqual([['2026-12-01', false], ['2026-11-30', true]]);
        expect(await getLedgerSummary()).toMatchObject({ reconciled: false, lastReconciledAsOf: '2026-12-01' });
    });

    it('refuses a bad date, cash, symbol or negative quantity', async () => {
        for (const bad of [
            { asOf: 'yesterday', cash: '1', positions: [] },
            { asOf: '2026-12-01', cash: 'x', positions: [] },
            { asOf: '2026-12-01', cash: '1', positions: [{ symbol: '1BAD', qty: '1' }] },
            { asOf: '2026-12-01', cash: '1', positions: [{ symbol: 'QQQI', qty: '-1' }] },
            // G5/B2: an empty quantity is unfinished input, never coerced to 0 shares
            { asOf: '2026-12-01', cash: '1', positions: [{ symbol: 'QQQI', qty: '' }] },
            { asOf: '2026-12-01', cash: '1', positions: [{ symbol: 'QQQI', qty: '3' }], cashOnly: true },
        ]) expect(await saveStatement(bad)).toEqual({ ok: false, error: 'invalid' });
    });

    it('IBKR and Schwab never mix', async () => {
        await importSchwabCsv('history.csv', SAMPLE);
        const ibkr = await getLedger('ibkr');
        expect(ibkr.entries).toEqual([]);
        expect(ibkr.lastImport).toBeNull();
        // an unknown account name falls back to Schwab
        expect((await getLedger('nope' as never)).account).toBe('schwab');
    });
});

describe('lib/ledger/store: the same file imported twice at once', () => {
    it('adds each row once', async () => {
        const parsed = parseSchwabCsv(SAMPLE);
        if (!parsed.ok) throw new Error('parse');
        const input = { account: 'schwab' as const, source: 'schwab_csv' as const, fileName: 'h.csv', text: SAMPLE, rows: parsed.rows, warnings: [] };
        const results = await Promise.all([writeImport('user-a', input), writeImport('user-a', input), writeImport('user-a', input)]);
        const total = parsed.rows.length;
        expect(results.reduce((s, r) => s + r.added, 0)).toBe(total);
        expect(await col('ledger_fills').countDocuments() + await col('ledger_cash_flows').countDocuments()).toBe(total);
        const records = await col('ledger_imports').find({}).toArray();
        expect(records).toHaveLength(3);
        // the import records add up to what is in the ledger (each row claimed by exactly one import)
        expect(records.reduce((s, r) => s + r.added, 0)).toBe(total);
        expect(records.every((r) => r.added + r.skipped === total)).toBe(true);
    });
});

describe('dividend reinvestment imports and manual posting', () => {
    const dripCsv = [
        'Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount',
        '12/08/2026,Reinvest Dividend,QQQI,ETF,,,,100',
        '12/08/2026,NRA Tax Adj,QQQI,ETF,,,,-30',
        '12/08/2026,Reinvest Shares,QQQI,ETF,1.4,50,,-70',
    ].join('\n');
    it('persists the two legs once and keeps the user scope', async () => {
        expect(await importSchwabCsv('drip.csv', dripCsv)).toMatchObject({ ok: true, added: 3 });
        expect(await importSchwabCsv('drip.csv', dripCsv)).toMatchObject({ ok: true, added: 0, skipped: 3 });
        const view = await getLedger('schwab');
        expect(view.holdings).toEqual({ positions: { QQQI: 1.4 }, cashCents: 0 });
        expect(view.entries.find(f => f.kind === 'fill')).toMatchObject({ reinvestment: true, amountCents: -7000 });
        user = 'user-b';
        expect((await getLedger('schwab')).entries).toEqual([]);
    });
    it('blocks old conflicting cash rows before inserting a second debit or overwriting anything', async () => {
        const parsed = parseSchwabCsv(dripCsv);
        if (!parsed.ok) throw Error(parsed.reason);
        const shares = parsed.rows.find(r => r.kind === 'fill')!;
        await col('ledger_cash_flows').insertOne({ userId: user, ...shares, type: 'other' });
        expect(await importSchwabCsv('drip.csv', dripCsv)).toEqual({ ok: false, error: 'reinvestmentConflict' });
        expect(await col('ledger_fills').countDocuments()).toBe(0);
        expect(await col('ledger_cash_flows').countDocuments()).toBe(1);
        expect(await col('ledger_imports').countDocuments()).toBe(0);
    });
    it('can identify the same existing broker fill on reimport, but never changes amounts or other users', async () => {
        const parsed = parseSchwabCsv(dripCsv);
        if (!parsed.ok) throw Error(parsed.reason);
        const shares = parsed.rows.find(r => r.kind === 'fill')!;
        if (shares.kind !== 'fill') throw Error('expected fill');
        const row = { ...shares, source: 'ibkr_flex' as const, account: 'ibkr', sourceRef: 'ibkr:trade:987' };
        const original = { ...row, reinvestment: false };
        await writeImport(user, { account: 'ibkr', source: 'ibkr_flex', fileName: 'old', text: 'old', rows: [original], warnings: [] });
        await writeImport('user-b', { account: 'ibkr', source: 'ibkr_flex', fileName: 'old', text: 'old', rows: [original], warnings: [] });
        expect(await writeImport(user, { account: 'ibkr', source: 'ibkr_flex', fileName: 'new', text: 'new', rows: [row], warnings: [] })).toEqual({ added: 0, skipped: 1 });
        expect(await col('ledger_fills').findOne({ userId: user })).toMatchObject({ qty: 1.4, reinvestment: true, amountCents: -7000 });
        expect(await col('ledger_fills').findOne({ userId: 'user-b' })).toMatchObject({ reinvestment: false });
    });
    it('validates manual DRIP buys and prevents overriding broker action classifications', async () => {
        const base = { date: '2026-12-08', symbol: 'QQQI', qty: 1.4, price: 50, fees: '', reinvestment: true };
        expect(await addManualFill({ ...base, qty: -1, note: 'sale' })).toEqual({ ok: false, error: 'invalid' });
        expect(await addManualFill({ ...base, reinvestment: 'true' as never })).toEqual({ ok: false, error: 'invalid' });
        expect(await setActionRule('Reinvest Shares', 'other')).toEqual({ ok: false, error: 'invalid' });
        expect(await setActionRule('Reinvest Dividend', 'deposit')).toEqual({ ok: false, error: 'invalid' });
        expect(await addManualFill(base)).toEqual({ ok: true });
        expect(await col('ledger_fills').findOne({ userId: user })).toMatchObject({ amountCents: -7000, reinvestment: true });
    });
});
