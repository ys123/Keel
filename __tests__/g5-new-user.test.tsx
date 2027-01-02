import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';
import en from '@/messages/en.json';
import { signUpDisabled } from '@/lib/auth/signup';
import { overviewStatus } from '@/lib/overview/status';
import StatusBar from '@/components/StatusBar';
import { parseStatementPositions } from '@/lib/ledger/statement-input';
import { isPreviewStep } from '@/lib/order-settings';
import { ibkrResultMessage } from '@/lib/ibkr/result-summary';

const read = (p: string) => readFileSync(p, 'utf8');
const render = (lines: ReturnType<typeof overviewStatus>) => renderToString(
    <NextIntlClientProvider locale="zh" messages={zh}><StatusBar lines={lines} /></NextIntlClientProvider>,
);

describe('G5-1 signup switch is known before the form', () => {
    it('reads DISABLE_SIGNUP exactly', () => {
        expect(signUpDisabled({ DISABLE_SIGNUP: 'true' })).toBe(true);
        expect(signUpDisabled({ DISABLE_SIGNUP: 'false' })).toBe(false);
        expect(signUpDisabled({})).toBe(false);
    });
    it('sign-in hides the create-account entry and sign-up explains instead of a form', () => {
        expect(read('app/(auth)/sign-in/page.tsx')).toContain('signUpDisabled');
        const up = read('app/(auth)/sign-up/page.tsx');
        expect(up).toContain('signUpDisabled');
        expect(zh.SignUp.closed).toContain('注册已关闭');
        expect(zh.SignIn.signUpClosed).toContain('注册已关闭');
    });
});

describe('G5-2 stale toasts', () => {
    it('auth error toast has a stable id dismissed on resubmit/success/unmount', () => {
        const src = read('app/(auth)/sign-in/SignInForm.tsx');
        expect(src).toContain("id: 'auth-error'");
        expect(src.match(/toast\.dismiss\('auth-error'\)/g)?.length).toBeGreaterThanOrEqual(2);
    });
    it('ibkr result toast is page-scoped', () => {
        const src = read('components/ibkr/IbkrSyncControls.tsx');
        expect(src).toContain("id: 'ibkr-sync-result'");
        expect(src).toContain("toast.dismiss('ibkr-sync-result')");
    });
});

describe('G5-3 empty-account next step priority', () => {
    it('first Schwab import outranks IBKR and no-bars is not called stale', () => {
        const lines = overviewStatus({
            ibkr: { connected: false }, ibkrNeeded: false,
            staleSymbols: [], noBarSymbols: ['QQQI'], pendingEvents: 0,
            firstImport: { account: 'schwab', source: 'schwab_csv' },
        });
        expect(lines.map((l) => l.key)).toEqual(['firstImport', 'noBars']);
        const html = render(lines);
        expect(html).toContain('导入嘉信 CSV');
        expect(html).toContain('尚未取得行情');
        expect(html).not.toContain('IBKR 没有连接');
        expect(html).not.toContain('落后超过一个交易日');
    });
    it('pending order and events outrank first import; IBKR import keeps the IBKR line', () => {
        const lines = overviewStatus({
            ibkr: { connected: false }, ibkrNeeded: true,
            staleSymbols: ['QQQI'], pendingEvents: 1, pendingOrder: true,
            firstImport: { account: 'ibkr', source: 'ibkr_flex' },
        });
        expect(lines.map((l) => l.key)).toEqual(['pendingOrder', 'events', 'firstImport', 'brokerNotConnected', 'stale']);
    });
});

describe('G5-4 default policy wording', () => {
    it('says the default is in force and needs no saving, everywhere it was催保存', () => {
        expect(zh.Calculator.noPolicy).toContain('默认规则已生效');
        expect(zh.Calculator.noPolicy).toContain('无需保存');
        expect(zh.PolicyCard.none).toContain('无需保存');
        expect(zh.Performance.policyNone).toContain('无需保存');
        for (const m of [zh, en]) {
            expect(m.Calculator.noPolicy).not.toMatch(/去个人资料|go to Profile/i);
        }
    });
});

describe('G5-5 import entry and IBKR result', () => {
    it('entry label matches the Profile landing page', () => {
        expect(zh.Calculator.stepFilledLink).toContain('个人资料');
        expect(zh.Calculator.stepFilledLink).not.toContain('去账本导入');
    });
    it('upload vs pull, added/existing/unbooked are separate', () => {
        expect(ibkrResultMessage('upload', { added: 1, skipped: 1, warnings: ['a', 'b', 'c'] }))
            .toEqual({ key: 'uploadPartial', values: { added: 1, skipped: 1, count: 3 } });
        expect(ibkrResultMessage('pull', { added: 0, skipped: 2, warnings: [] }))
            .toEqual({ key: 'pulled', values: { added: 0, skipped: 2, count: 0 } });
        expect(zh.Ibkr.uploadPartial).toContain('上传');
        expect(zh.Ibkr.uploadPartial).toContain('未入账');
        expect(zh.Ibkr.uploadPartial).not.toContain('拉取成功');
    });
});

describe('G5-6 cash-only statement', () => {
    it('empty quantity with a symbol is rejected on raw input, never coerced to zero', () => {
        expect(parseStatementPositions([{ symbol: 'QQQI', qty: '' }])).toBeNull();
        expect(parseStatementPositions([{ symbol: 'QQQI', qty: '  ' }])).toBeNull();
        expect(parseStatementPositions([{ symbol: '', qty: '3' }])).toBeNull();
        expect(parseStatementPositions([{ symbol: 'QQQI', qty: '0' }])).toEqual([{ symbol: 'QQQI', qty: 0 }]);
    });
    it('cash-only confirmation is the only empty-positions path and cannot hide rows', () => {
        expect(parseStatementPositions([], true)).toEqual([]);
        expect(parseStatementPositions([{ symbol: 'QQQI', qty: '3' }], true)).toBeNull();
        const form = read('components/ledger/StatementForm.tsx');
        expect(form).toContain('cashOnly');
        expect(zh.LedgerPage.cashOnly).toContain('仅现金');
        // the plan basket must not prefill as a holding
        expect(read('lib/profile-tab-data.ts')).not.toContain('symbols.length ? symbols : basket');
    });
});

describe('G5-7 non-buy-day date', () => {
    it('past unplaced buy date with a future preview is a preview step', () => {
        expect(isPreviewStep('2026-12-28', '2027-01-04', '2027-01-01', false)).toBe(true);
        expect(isPreviewStep('2026-12-28', '2027-01-04', '2027-01-01', true)).toBe(false);
        expect(isPreviewStep('2027-01-04', '2027-01-04', '2027-01-04', false)).toBe(false);
        expect(zh.Calculator.stepPlacedPreview).toContain('今天无需下单');
        expect(zh.Calculator.stepPlacedPreview).toContain('{date}');
    });
});

describe('G5-8 plan copy does not hardcode Schwab', () => {
    it('steps/copy/deposit messages are broker-neutral', () => {
        for (const m of [zh, en]) {
            for (const k of ['stepPlaced', 'stepPlacedNoDate', 'stepFilled', 'tapToCopy', 'prefillDeposit'] as const) {
                expect(m.Calculator[k], k).not.toMatch(/Schwab|嘉信/);
            }
        }
    });
});
