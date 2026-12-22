// 2026-12-17: after deploying 70bd442 every IBKR pull said "这不是 Activity Flex Query 的 XML". IBKR answers
// "statement is being generated" (1019) with <Status>Warn</Status>, which the client took for the report.
import { afterEach, describe, expect, it } from 'vitest';
import { fetchFlexStatement, resetFlexLimiter, type FlexDeps } from '@/lib/ibkr/flex';
import { describeNonFlex, parseFlexXml } from '@/lib/ibkr/parse';

const TOKEN = 'abcdef0123456789abcdef';
const XML = '<FlexQueryResponse queryName="q" type="AF"><FlexStatements count="1"><FlexStatement accountId="U1" toDate="20261216"></FlexStatement></FlexStatements></FlexQueryResponse>';
const sentOk = '<FlexStatementResponse timestamp="t"><Status>Success</Status><ReferenceCode>1234567890</ReferenceCode><Url>https://example/GetStatement</Url></FlexStatementResponse>';
const warn = (code: string) => `<FlexStatementResponse timestamp="t"><Status>Warn</Status><ErrorCode>${code}</ErrorCode><ErrorMessage>Statement generation in progress. Please try again shortly.</ErrorMessage></FlexStatementResponse>`;

function fake(answers: string[]) {
    let now = 1_000_000;
    const sleeps: number[] = [];
    const deps: FlexDeps = {
        fetch: async () => { const body = answers.shift() ?? ''; return { ok: true, status: 200, text: async () => body }; },
        sleep: async (ms) => { sleeps.push(ms); now += ms; },
        now: () => now,
    };
    return { deps, sleeps };
}

describe('Flex client: a Warn answer is not a report', () => {
    afterEach(() => resetFlexLimiter());
    it('1019 with Status Warn is waited out, then the report arrives', async () => {
        const f = fake([sentOk, warn('1019'), warn('1019'), XML]);
        const r = await fetchFlexStatement(TOKEN, '987654', f.deps);
        expect(r).toEqual({ ok: true, xml: XML });
        expect(f.sleeps.filter((ms) => ms >= 5_000)).toEqual([5_000, 10_000]);
    });
    it('1019 Warn every time ends as notReady, not as a report', async () => {
        const f = fake([sentOk, ...Array(10).fill(warn('1019'))]);
        expect(await fetchFlexStatement(TOKEN, '987654', f.deps)).toMatchObject({ ok: false, error: 'notReady', code: '1019' });
    });
});

describe('what came back instead of a Flex XML', () => {
    it('names it without account numbers', () => {
        expect(describeNonFlex('')).toBe('empty');
        expect(describeNonFlex('"ClientAccountID","AccountAlias","Model"\n"U1234567","",""')).toBe('csv');
        expect(describeNonFlex('<!DOCTYPE html><html>maintenance</html>')).toBe('html');
        expect(describeNonFlex(warn('1020'))).toBe('ibkr-1020');
        expect(describeNonFlex('<FlexQueryResponse queryName="q"><FlexStatements count="0"></FlexStatements></FlexQueryResponse>')).toBe('xml-no-statement');
        expect(describeNonFlex('<?xml version="1.0"?><Something/>')).toBe('xml:xml');
        expect(describeNonFlex('hello')).toBe('text');
    });
    it('the parser passes it on', () => {
        expect(parseFlexXml('"ClientAccountID","Symbol"\n')).toEqual({ ok: false, reason: 'not-flex', got: 'csv' });
    });
});
