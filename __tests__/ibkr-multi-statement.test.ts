// The IBKR reconciliation that was always "不一致" (README §14 观察): a Flex file with one FlexStatement per day (a query
// broken out by day, or a year of history) has Open Positions and a Cash Report in every one of them. The parser added
// all days up and took the first day's cash: SPCX 12 shares held 131 days read 1,572; QQQM sold weeks ago still read 8;
// cash read $0.00 (day one). Only each account's latest statement is the period end.
import { describe, expect, it } from 'vitest';
import { latestStatements, parseFlexXml, statementBlocks } from '@/lib/ibkr/parse';

const day = (i: number) => {
    const d = new Date(Date.UTC(2026, 4, 1) + i * 86_400_000);
    return d.toISOString().slice(0, 10).replace(/-/g, '');
};
function statement(account: string, date: string, positions: [string, number, number][], cash: number) {
    return `<FlexStatement accountId="${account}" fromDate="${date}" toDate="${date}" period="Daily" whenGenerated="${date};200000">
<OpenPositions>
${positions.map(([s, q, m]) => `<OpenPosition accountId="${account}" currency="USD" assetCategory="STK" symbol="${s}" position="${q}" markPrice="${m}" levelOfDetail="SUMMARY" />`).join('\n')}
</OpenPositions>
<CashReport>
<CashReportCurrency accountId="${account}" currency="BASE_SUMMARY" endingCash="${cash}" levelOfDetail="BaseCurrency" />
<CashReportCurrency accountId="${account}" currency="USD" endingCash="${cash}" levelOfDetail="Currency" />
</CashReport>
</FlexStatement>`;
}
const file = (statements: string[]) => `<FlexQueryResponse queryName="history" type="AF"><FlexStatements count="${statements.length}">\n${statements.join('\n')}\n</FlexStatements></FlexQueryResponse>`;

describe('a Flex file with one statement per day', () => {
    // QQQM held (8) for the first 10 days then sold; SPCX 12 from day 0; cash 0 on day 0, 1,113.97 at the end
    const days = Array.from({ length: 131 }, (_, i) => statement('U1234567', day(i), [
        ['SPCX', 12, 30], ...(i < 10 ? [['QQQM', 8, 295.02] as [string, number, number]] : []),
    ], i === 0 ? 0 : 1113.97));
    const xml = file(days);

    it('reads only the last day: positions, marks and cash are the period end', () => {
        const r = parseFlexXml(xml);
        if (!r.ok || !r.statement) throw new Error('no statement');
        expect(r.statement.asOf).toBe('2026-09-08');
        expect(r.statement.positions).toEqual({ SPCX: 12 });
        expect(r.statement.cashCents).toBe(111_397);
        expect(r.statement.marks).toEqual({ SPCX: 30 });
    });

    it('the order in the file does not matter (latest toDate wins)', () => {
        const r = parseFlexXml(file([...days].reverse()));
        if (!r.ok || !r.statement) throw new Error('no statement');
        expect(r.statement.positions).toEqual({ SPCX: 12 });
        expect(r.statement.cashCents).toBe(111_397);
    });
});

describe('several accounts in one file', () => {
    it('adds the latest statement of each account', () => {
        const xml = file([
            statement('U1', '20261210', [['NVDA', 2, 100]], 50),
            statement('U1', '20261211', [['NVDA', 3, 101]], 60),
            statement('U2', '20261211', [['NVDA', 1, 101], ['MSFT', 1.5, 400]], 40.5),
        ]);
        expect(latestStatements(xml).map((b) => [b.attrs.accountId, b.attrs.toDate])).toEqual([['U1', '20261211'], ['U2', '20261211']]);
        const r = parseFlexXml(xml);
        if (!r.ok || !r.statement) throw new Error('no statement');
        expect(r.statement.positions).toEqual({ NVDA: 4, MSFT: 1.5 });
        expect(r.statement.cashCents).toBe(10_050);
        expect(r.accountIds).toEqual(['U1', 'U2']);
    });
    it('fractional shares are not left with float noise', () => {
        const xml = file([statement('U1', '20261211', [['IBKR', 10.7867, 60]], 0), statement('U2', '20261211', [['IBKR', 0.1, 60]], 0)]);
        const r = parseFlexXml(xml);
        expect(r.ok && r.statement?.positions).toEqual({ IBKR: 10.8867 });
    });
    it('a file without FlexStatement blocks is one block', () => {
        expect(statementBlocks('<x/>')).toHaveLength(1);
    });
});
