import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchFlexStatement, maskToken, resetFlexLimiter, sendFlexRequest, RETRY_DELAYS_MS, type FlexDeps } from '@/lib/ibkr/flex';
import { flexDate, ibkrRuleKey, parseFlexXml } from '@/lib/ibkr/parse';
import { tokenState } from '@/lib/ibkr/token';
import { cronAuthorized } from '@/lib/ibkr/cron-auth';
import { deriveHoldings, newRows, reconcile } from '@/lib/ledger/derive';
import { sumTotals, valueLedger } from '@/lib/ledger/value';
import { exposureOf } from '@/lib/exposure';

vi.mock('@/lib/ibkr/sync', () => ({ syncAllIbkr: vi.fn(async () => ({ users: 1, synced: 1, added: 3, errors: [] })) }));

const XML = readFileSync(join(__dirname, 'fixtures/ibkr-flex.xml'), 'utf8');
const TOKEN = 'abcdef0123456789abcdef';

describe('Flex XML parser (B22, B23)', () => {
    it('books trades, USD cash transactions and the FX conversion; skips summaries and other currencies', () => {
        const r = parseFlexXml(XML);
        if (!r.ok) throw new Error('parse failed');
        expect(r.accountIds).toEqual(['U0000000']);
        expect(r.rows.map((x) => x.sourceRef).sort()).toEqual([
            'ibkr:cash:500000001', 'ibkr:cash:500000003', 'ibkr:cash:500000004',
            'ibkr:trade:400000001', 'ibkr:trade:400000002', 'ibkr:trade:400000003',
        ]);
        expect(r.rows.every((x) => x.account === 'ibkr' && x.source === 'ibkr_flex')).toBe(true);
        const aapl = r.rows.find((x) => x.sourceRef === 'ibkr:trade:400000001');
        expect(aapl).toMatchObject({ kind: 'fill', symbol: 'AAPL', qty: 10, price: 190, feesCents: 100, amountCents: -190100, effectiveDate: '2026-12-02', postedDate: '2026-12-03' });
        expect(r.rows.find((x) => x.sourceRef === 'ibkr:trade:400000003')).toMatchObject({ kind: 'cash_flow', type: 'deposit', amountCents: 74000 });
        expect(r.rows.find((x) => x.sourceRef === 'ibkr:cash:500000004')).toMatchObject({ type: 'other', symbol: 'AAPL', amountCents: -72 });
        expect(r.warnings.some((w) => w.includes('SGD'))).toBe(true);
    });

    it('matches Open Positions share for share and Cash Report cash within $0.01 (B23)', () => {
        const r = parseFlexXml(XML);
        if (!r.ok || !r.statement || r.statement.cashCents === null) throw new Error('no statement');
        expect(r.statement.asOf).toBe('2026-12-07');
        const holdings = deriveHoldings(r.rows);
        const check = reconcile(holdings, { positions: r.statement.positions, cashCents: r.statement.cashCents });
        expect(check.ok).toBe(true);
        expect(holdings.positions).toEqual({ AAPL: 10, VOO: 5 });
        expect(Math.abs(check.cash.diff)).toBeLessThanOrEqual(1);
    });

    it('adds nothing on a second import of the same report (B22)', () => {
        const first = parseFlexXml(XML);
        const second = parseFlexXml(XML);
        if (!first.ok || !second.ok) throw new Error('parse failed');
        const stored = new Set(newRows(new Set(), first.rows).map((r) => r.sourceRef));
        expect(stored.size).toBe(6);
        expect(newRows(stored, second.rows)).toEqual([]);
    });

    it('pauses the whole batch on an unknown Cash Transactions type, and resumes once it is classified (B22)', () => {
        const odd = XML.replace('</CashTransactions>',
            '<CashTransaction currency="USD" type="Commission Adjustments" dateTime="20261206" amount="0.5" description="ADJ" transactionID="500000009" levelOfDetail="DETAIL" />\n</CashTransactions>');
        const r = parseFlexXml(odd);
        expect(r).toEqual({ ok: false, reason: 'unknown-types', unknown: [{ action: 'Commission Adjustments', count: 1, example: 'ADJ' }] });
        const again = parseFlexXml(odd, { [ibkrRuleKey('Commission Adjustments')]: 'other' });
        expect(again.ok && again.rows.length).toBe(7);
    });

    it('refuses anything that is not a Flex report, and reads both date styles', () => {
        expect(parseFlexXml('<html></html>')).toEqual({ ok: false, reason: 'not-flex', got: 'html' });
        expect(flexDate('20261203;101500')).toBe('2026-12-03');
        expect(flexDate('2026-12-03, 10:15:00')).toBe('2026-12-03');
        expect(flexDate('')).toBe('');
    });

    it("reads a '>' inside a quoted value, single quotes, and leaves a bad character reference alone", () => {
        const xml = `<FlexQueryResponse><FlexStatements><FlexStatement accountId="U1" toDate="20261207"><Trades>
            <Trade tradeID='9001' symbol="SPY" description="S&amp;P 500 &gt; ETF a>b" tradeDate="20261202" quantity="2" tradePrice="600" netCash="-1200" currency="USD" buySell="BUY" levelOfDetail="EXECUTION"/>
            </Trades><CashTransactions>
            <CashTransaction transactionID="9002" type="Dividends" symbol="SPY" amount="1.5" currency="USD" dateTime="20261203" description="bad &#99999999; ref" levelOfDetail="DETAIL"/>
            </CashTransactions></FlexStatement></FlexStatements></FlexQueryResponse>`;
        const r = parseFlexXml(xml);
        if (!r.ok) throw new Error('parse failed');
        expect(r.rows.find((x) => x.sourceRef === 'ibkr:trade:9001')).toMatchObject({ symbol: 'SPY', qty: 2, amountCents: -120000, description: 'S&P 500 > ETF a>b' });
        expect(r.rows.find((x) => x.sourceRef === 'ibkr:cash:9002')).toMatchObject({ amountCents: 150, description: 'bad &#99999999; ref' });
    });

    it('stays fast on a large malformed file', () => {
        const xml = `<FlexQueryResponse><FlexStatement accountId="U1"><Trade${' a="1"'.repeat(200_000)} b`;
        const t0 = performance.now();
        expect(parseFlexXml(xml).ok).toBe(false);
        expect(performance.now() - t0).toBeLessThan(2_000);
    });
});

// A fake IBKR: scripted answers, recorded URLs and sleeps, a clock that advances with each sleep
function fakeIbkr(answers: string[]) {
    let now = 1_000_000;
    const urls: string[] = [];
    const sleeps: number[] = [];
    const deps: FlexDeps = {
        fetch: async (url) => { urls.push(url); const body = answers.shift() ?? ''; return { ok: true, status: 200, text: async () => body }; },
        sleep: async (ms) => { sleeps.push(ms); now += ms; },
        now: () => now,
    };
    return { deps, urls, sleeps };
}
const fail = (code: string, msg = 'x') => `<FlexStatementResponse timestamp="t"><Status>Fail</Status><ErrorCode>${code}</ErrorCode><ErrorMessage>${msg}</ErrorMessage></FlexStatementResponse>`;
const sentOk = '<FlexStatementResponse timestamp="t"><Status>Success</Status><ReferenceCode>1234567890</ReferenceCode><Url>https://example/GetStatement</Url></FlexStatementResponse>';

describe('Flex client (B24, B25)', () => {
    afterEach(() => resetFlexLimiter());

    it('sends v=3 with the token and Query ID, then fetches with the reference code', async () => {
        const ibkr = fakeIbkr([sentOk, XML]);
        const r = await fetchFlexStatement(TOKEN, '987654', ibkr.deps);
        expect(r).toEqual({ ok: true, xml: XML });
        expect(ibkr.urls[0]).toMatch(/\/SendRequest\?t=abcdef0123456789abcdef&q=987654&v=3$/);
        expect(ibkr.urls[1]).toMatch(/\/GetStatement\?t=abcdef0123456789abcdef&q=1234567890&v=3$/);
    });

    it('backs off 5, 10, 20 s while the report is being generated (1019), then succeeds (B24)', async () => {
        const ibkr = fakeIbkr([sentOk, fail('1019'), fail('1019'), fail('1019'), XML]);
        const r = await fetchFlexStatement(TOKEN, '987654', ibkr.deps);
        expect(r.ok).toBe(true);
        expect(ibkr.sleeps.filter((ms) => ms >= 5_000)).toEqual([5_000, 10_000, 20_000]);
    });

    it('gives up after 5 attempts of GetStatement (B24)', async () => {
        const ibkr = fakeIbkr([sentOk, ...Array(10).fill(fail('1019'))]);
        const r = await fetchFlexStatement(TOKEN, '987654', ibkr.deps);
        expect(r).toMatchObject({ ok: false, error: 'notReady', code: '1019' });
        expect(ibkr.urls.filter((u) => u.includes('GetStatement'))).toHaveLength(RETRY_DELAYS_MS.length + 1);
    });

    it('keeps to one request a second and ten a minute', async () => {
        const ibkr = fakeIbkr(Array(11).fill(sentOk));
        for (let i = 0; i < 11; i++) await sendFlexRequest(TOKEN, '987654', ibkr.deps);
        expect(ibkr.sleeps.slice(0, 9).every((ms) => ms === 1_000)).toBe(true);
        expect(ibkr.sleeps.at(-1)).toBeGreaterThan(1_000); // the 11th waits for the minute window
    });

    it('maps IBKR error codes and never returns the token (B25)', async () => {
        const ibkr = fakeIbkr([fail('1012', `Token ${TOKEN} has expired. See ...SendRequest?t=${TOKEN}&q=1`)]);
        const r = await sendFlexRequest(TOKEN, '987654', ibkr.deps);
        expect(r).toMatchObject({ ok: false, error: 'expired', code: '1012' });
        expect(JSON.stringify(r)).not.toContain(TOKEN);
        const thrown: FlexDeps = { ...fakeIbkr([]).deps, fetch: async (url) => { throw new Error(`connect ECONNRESET ${url}`); } };
        const down = await sendFlexRequest(TOKEN, '987654', thrown);
        expect(down).toMatchObject({ ok: false, error: 'unreachable' });
        expect(JSON.stringify(down)).not.toContain(TOKEN);
        expect(JSON.stringify(down)).toContain('t=***');
    });

    it('masks t= and the token itself (B25)', () => {
        expect(maskToken('https://x/SendRequest?t=SECRETVALUE123&q=1&v=3')).toBe('https://x/SendRequest?t=***&q=1&v=3');
        expect(maskToken('bad token SECRETVALUE123 here', 'SECRETVALUE123')).toBe('bad token *** here');
    });
});

describe('daily pull route (B24)', () => {
    const headers = (h: Record<string, string>) => new Headers(h);
    it('needs CRON_SECRET', () => {
        const secret = 'a-long-cron-secret-value';
        expect(cronAuthorized(headers({}), secret)).toBe(false);
        expect(cronAuthorized(headers({ 'x-cron-secret': 'wrong-secret-value-123' }), secret)).toBe(false);
        expect(cronAuthorized(headers({ 'x-cron-secret': secret }), '')).toBe(false); // none configured: nobody gets in
        expect(cronAuthorized(headers({ 'x-cron-secret': 'short' }), 'short')).toBe(false);
        expect(cronAuthorized(headers({ 'x-cron-secret': secret }), secret)).toBe(true);
        expect(cronAuthorized(headers({ authorization: `Bearer ${secret}` }), secret)).toBe(true);
    });

    it('answers 401 without the secret and runs the pull with it', async () => {
        vi.stubEnv('CRON_SECRET', 'a-long-cron-secret-value');
        const { POST } = await import('@/app/api/ledger/ibkr-sync/route');
        const { syncAllIbkr } = await import('@/lib/ibkr/sync');
        const no = await POST(new Request('http://x/api/ledger/ibkr-sync', { method: 'POST' }));
        expect(no.status).toBe(401);
        expect(syncAllIbkr).not.toHaveBeenCalled();
        const yes = await POST(new Request('http://x/api/ledger/ibkr-sync', { method: 'POST', headers: { 'x-cron-secret': 'a-long-cron-secret-value' } }));
        expect(yes.status).toBe(200);
        expect(await yes.json()).toEqual({ ok: true, users: 1, synced: 1, added: 3, errors: [] });
        vi.unstubAllEnvs();
    });
});

describe('token expiry', () => {
    it('warns 14 days ahead and stops after the expiry day', () => {
        expect(tokenState('2027-01-31', '2027-01-01')).toEqual({ state: 'ok', daysLeft: 30 });
        expect(tokenState('2027-01-15', '2027-01-01')).toEqual({ state: 'expiring', daysLeft: 14 });
        expect(tokenState('2027-01-01', '2027-01-01')).toEqual({ state: 'expiring', daysLeft: 0 });
        expect(tokenState('2026-12-31', '2027-01-01').state).toBe('expired');
    });
});

describe('accounts kept apart (B21, B26)', () => {
    const parsed = parseFlexXml(XML);
    const ibkrRows = parsed.ok ? parsed.rows : [];
    const schwabRows = [
        { kind: 'cash_flow' as const, postedDate: '2026-12-01', effectiveDate: '2026-12-01', type: 'deposit', amountCents: 300_000, action: 'MoneyLink Transfer', sourceRef: 's1' },
        { kind: 'fill' as const, postedDate: '2026-12-09', effectiveDate: '2026-12-09', symbol: 'QQQI', qty: 50, amountCents: -250_000, action: 'Buy', sourceRef: 's2' },
    ];
    const prices = { AAPL: 192, VOO: 501, QQQI: 51 };

    it('values each account on its own; the total row is their sum (B21)', () => {
        const ibkr = valueLedger(ibkrRows, prices).totals;
        const schwab = valueLedger(schwabRows, prices).totals;
        const total = sumTotals([ibkr, schwab]);
        expect(total.accountValueCents).toBe((ibkr.accountValueCents ?? 0) + (schwab.accountValueCents ?? 0));
        expect(total.totalReturnCents).toBe((ibkr.totalReturnCents ?? 0) + (schwab.totalReturnCents ?? 0));
        expect(schwab.accountValueCents).toBe(50 * 5100 + 50_000);
        expect(sumTotals([ibkr, { ...schwab, accountValueCents: null }]).accountValueCents).toBeNull();
    });

    it('judges the single-stock limit on the IBKR ledger only (B26)', () => {
        const snapshot = (rows: Parameters<typeof valueLedger>[0]) => {
            const v = valueLedger(rows, prices);
            return { positions: Object.fromEntries(v.positions.filter((p) => p.qty > 0).map((p) => [p.symbol, p.marketValueCents ?? 0])), cashCents: v.cashCents };
        };
        const e = exposureOf('AAPL', snapshot(ibkrRows), snapshot(schwabRows), {}, 0.15);
        expect(e.ibkrDirectCents).toBe(192_000);
        expect(e.ibkrTotalCents).toBe(192_000 + 250_500 + 633_968);
        expect(e.overLimit).toBe(true); // 192000 / 1076468 = 17.8%
        // A Schwab holding never counts as IBKR, and IBKR rows never as Schwab
        expect(exposureOf('QQQI', snapshot(ibkrRows), snapshot(schwabRows), {}, 0.15).ibkrDirectCents).toBe(0);
    });
});
