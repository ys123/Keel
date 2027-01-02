// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import zh from '@/messages/zh.json';

const sonner = vi.hoisted(() => ({
    success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: sonner, Toaster: () => null }));
const signIn = vi.hoisted(() => vi.fn());
vi.mock('@/lib/actions/auth.actions', () => ({ signInWithEmail: signIn, signInWithSocial: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => '/sign-in' }));
const fmt = (ns: Record<string, unknown>) => (key: string, vals: Record<string, unknown> = {}) => {
    let node: unknown = ns;
    for (const part of key.split('.')) node = (node as Record<string, unknown>)?.[part];
    return String(node ?? key).replace(/\{(\w+)(?:,[^}]*)?\}/g, (_, k: string) => String(vals[k] ?? ''));
};
vi.mock('next-intl/server', () => ({
    getTranslations: async (ns: string) => fmt((zh as unknown as Record<string, Record<string, unknown>>)[ns]),
    getLocale: async () => 'zh', getTimeZone: async () => 'UTC',
}));
vi.mock('@/lib/actions/receipt.actions', () => ({ saveReceiptCheck: vi.fn(async () => true) }));
vi.mock('@/lib/actions/order-settings.actions', () => ({ reconcileOrderLeg: vi.fn(async () => true) }));

import NextStep from '@/components/overview/NextStep';
import SignInForm from '@/app/(auth)/sign-in/SignInForm';
import SignUpPage from '@/app/(auth)/sign-up/page';
import AnnualReviewPanel from '@/components/review/AnnualReviewPanel';
import { ValuationNote } from '@/components/review/ReviewOverview';
import BoundaryChoice from '@/components/calculator/BoundaryChoice';
import OrderGatePanel from '@/components/calculator/OrderGatePanel';
import OrderBox from '@/components/calculator/OrderBox';
import { idleCash, cycleTotals, type CashEntry, type CycleRow } from '@/lib/review/cycle';
import { cycleTableTotals } from '@/lib/review/overview';
import { slotDisplayCents } from '@/lib/order-budget';
import { overviewStatus } from '@/lib/overview/status';
import { countEtf } from '@/lib/overview/orders';
import { DEFAULT_POLICY } from '@/lib/policy';
import { DEFAULT_ORDER_SETTINGS } from '@/lib/order-settings';
import { qualityByCycle, qualityRows, summarizeQuality, type QualityRow } from '@/lib/review/fill-quality';
import { valuationNotes, isShareAdjustmentEntry } from '@/lib/valuation-check';
import { boundaryLastState } from '@/lib/boundary';
import { toast } from '@/lib/toast';
import type { AnnualReview } from '@/lib/review/annual';
import type { OrderGuide } from '@/lib/actions/order-settings.actions';

const render = (node: React.ReactNode) => renderToString(
    <NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{node}</NextIntlClientProvider>);

describe('L2-F1 empty account next step', () => {
    const cycle = { key: '2026-12', year: 2026, month: 12, dates: ['2026-12-09', '2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04'], next: '2027-01-04' };
    it('no buys: no checkmark claim, unstarted cycle is not labelled 5/5', () => {
        const html = render(<NextStep cycle={cycle} today="2027-01-01" status={[]} etf={0} stocks={0}
            placed={false} filled={false} completed={[]} recorded={0} notStarted />);
        expect(html).not.toContain('✓ 有买入记录');
        expect(html).toContain('尚无买入记录');
        expect(html).not.toContain('第 5/5 次');
        expect(html).toContain('尚未开始');
    });
    it('with a recorded buy the checkmark label stays', () => {
        const html = render(<NextStep cycle={cycle} today="2027-01-01" status={[]} etf={0} stocks={0}
            placed={false} filled={false} completed={['2026-12-28']} recorded={1} />);
        expect(html).toContain('✓ 有买入记录');
        expect(html).toContain('第 5/5 次');
    });
});

describe('L2-F2 wait days belong to the cycle that spent the money', () => {
    it('deposit arriving 2027-01-08, spent in the 2027-01 cycle: wait on the 2027-01 row', () => {
        const e = (date: string, amountCents: number, kind: CashEntry['kind']): CashEntry =>
            ({ account: 'schwab', date, amountCents, kind });
        const entries = [e('2027-01-08', 100_000, 'deposit'),
            e('2027-01-11', -14_700, 'buy'), e('2027-01-19', -19_600, 'buy'), e('2027-01-25', -19_600, 'buy'),
            e('2027-02-01', -19_600, 'buy'), e('2027-02-08', -24_500, 'buy')];
        const rows = idleCash(entries, { closed: new Set(), funding: [] }, '2027-02-09', new Map());
        const jan = rows.find((r) => r.key === '2027-01')!;
        const dec = rows.find((r) => r.key === '2026-12')!;
        expect(jan.waitDays).toBeCloseTo(18.6, 5);
        expect(jan.waitAmountCents).toBe(98_000);
        expect(dec.waitDays).toBeNull();
    });
});

describe('L2-F3 future slots show their allocation on the settled day', () => {
    it('gate/pending do not blank a future slot; today still gated', () => {
        const base = { today: '2027-01-11', placed: false, planAmount: 21_325, unavailable: false,
            invalid: false, pending: true, verified: false, gateBlocked: true };
        expect(slotDisplayCents({ ...base, date: '2027-01-19' })).toBe(21_325);
        expect(slotDisplayCents({ ...base, date: '2027-01-11' })).toBeNull();
        expect(slotDisplayCents({ ...base, date: '2027-01-19', unavailable: true })).toBeNull();
        expect(slotDisplayCents({ ...base, date: '2027-01-04' })).toBeNull();
    });
});

describe('L2-F5 no negative zero in the annual panel', () => {
    it('withheld -0 and a tiny negative XIRR render as 0.00', async () => {
        const review = {
            valuationDate: '2027-02-09', scopes: ['all'], names: {},
            sinceOpen: { all: { xirr: -0.00001 } },
            years: [{ year: 2027, ytd: true, xirr: { all: -0.00001 }, depositsCents: 100_000, endValueCents: 102_000,
                distributionsGrossCents: 0, withheldCents: -0, withheldRate: -0.0001, distributionsNetCents: -0,
                reinvestedCents: 0, reinvestmentCount: 0, sells: [] }],
        } as unknown as AnnualReview;
        const html = render(await AnnualReviewPanel({ review }));
        expect(html).not.toContain('$-0.00');
        expect(html).not.toContain('-0.00%');
        expect(html).not.toContain('-0.0%');
        expect(html).toContain('$0.00');
    });
});

describe('L2-F7 toasts replace instead of stacking', () => {
    it('general toasts share one id; explicit ids are kept', () => {
        toast.success('导入完成');
        toast.success('新增 0 条');
        expect(sonner.success).toHaveBeenLastCalledWith('新增 0 条', expect.objectContaining({ id: 'app-toast' }));
        expect(sonner.success.mock.calls[0][1]).toMatchObject({ id: 'app-toast' });
        toast.error('登录失败', { id: 'auth-error' });
        expect(sonner.error).toHaveBeenLastCalledWith('登录失败', expect.objectContaining({ id: 'auth-error' }));
    });
});

describe('L6-13 valuation check', () => {
    it('stale is judged against the valuation date, not today', () => {
        // price Fri 2027-01-08, valuation Mon 2027-01-11: one session behind, not stale
        const ok = valuationNotes({ valuationDate: '2027-01-11', held: [{ symbol: 'QQQI', priceDate: '2027-01-08' }],
            splits: [], corporateActions: [] });
        expect(ok.stale).toEqual([]);
        const stale = valuationNotes({ valuationDate: '2027-01-15', held: [{ symbol: 'QQQI', priceDate: '2027-01-08' }],
            splits: [], corporateActions: [] });
        expect(stale.stale).toEqual([{ symbol: 'QQQI', priceDate: '2027-01-08' }]);
    });
    it('a manual split entry (no CA prefix) matches the split', () => {
        expect(isShareAdjustmentEntry({ kind: 'fill', symbol: 'QQQI', qty: 10, price: 0, amountCents: 0, action: 'Stock Split', description: '' })).toBe(true);
        expect(isShareAdjustmentEntry({ kind: 'fill', symbol: 'QQQI', qty: 10, price: 0, amountCents: 0, action: '手工拆股', description: '2:1' })).toBe(true);
        expect(isShareAdjustmentEntry({ kind: 'fill', symbol: 'QQQI', qty: 3, price: 49, amountCents: -14_700, action: 'Buy', description: '' })).toBe(false);
        expect(isShareAdjustmentEntry({ kind: 'fill', symbol: 'QQQI', qty: 3, price: 0, amountCents: 0, action: 'TRANSFER', description: '' })).toBe(false);
    });
    it('a failed check is labelled, never silent', () => {
        const html = render(<ValuationNote valuation={{ valuationDate: '2027-02-09', stale: [], missing: [],
            unverifiedSplits: [], checkFailed: true }} />);
        expect(html).toContain('data-valuation-note');
        expect(html).toContain('估值完整性检查失败');
    });
});

describe('L6-14 caliber alignment', () => {
    it('token warnings are silent when no Portfolio needs IBKR', () => {
        const base = { pendingEvents: 0, staleSymbols: [] as string[] };
        expect(overviewStatus({ ...base, ibkrNeeded: false,
            ibkr: { connected: true, token: { state: 'expired', daysLeft: 0 } } })).toEqual([]);
        expect(overviewStatus({ ...base, ibkrNeeded: true,
            ibkr: { connected: true, token: { state: 'expired', daysLeft: 0 } } }).map((l) => l.key)).toEqual(['tokenExpired']);
    });
    it('overview count honours a recorded manual attestation for today', () => {
        const day = '2027-01-11';
        const cycle = { key: '2027-01', year: 2027, month: 1, dates: [day], next: day };
        const settings = { ...DEFAULT_ORDER_SETTINGS, month: { '2027-01': '1000' }, manual: { QQQI: '50' } };
        const ref = { closeCents: 5000, markup: 0.005, adjustmentUnknown: true,
            freshness: { stale: false, lastDate: '2027-01-08', expected: '2027-01-08', behind: 0 } } as never;
        const guide = { cashCents: 100_000, importState: { state: 'ok', days: 1 },
            tickets: [{ date: day, symbol: 'QQQI', legs: [], actionAttested: { source: '券商页面' } }] } as unknown as OrderGuide;
        expect(countEtf(cycle, settings, DEFAULT_POLICY, [], {}, 'QQQI', ref, guide)).toBe(1);
        const unattested = { ...guide, tickets: [] } as unknown as OrderGuide;
        expect(countEtf(cycle, settings, DEFAULT_POLICY, [], {}, 'QQQI', ref, unattested)).toBe(0);
    });
    it('cycleTotals fees cover finished rows only, same scope as the table idle totals', () => {
        const row = (key: string, status: CycleRow['status'], timingUsd: number | null, feesCents: number): CycleRow => ({
            key, d1: `${key}-09`, next: `${key}-09`, account: 'schwab', symbol: 'QQQI', status, buys: 1, offPlan: 0,
            qty: 1, feesCents, avgA: 50, avgB: 50, p1: 50, tradingDays: 20, timingUsd,
            splitVsLumpUsd: timingUsd, markupWindow: 500, onPlan: true,
        });
        const rows = [row('2027-01', 'done', 1, 100), row('2027-02', 'running', null, 900), row('2026-12', 'done', null, 700)];
        expect(cycleTotals(rows).feesCents).toBe(100);
        const idle = rows.map((r) => ({ key: r.key, d1: r.d1, next: r.next, account: 'schwab', status: 'done' as const,
            days: 30, dollarDaysCents: 300_000, avgIdleCents: 10_000, waitDays: 10, waitAmountCents: 1000, opportunityUsd: 1 }));
        // the timing-null finished row is out of the fee scope, so its idle row is out too
        expect(cycleTableTotals(rows, idle).idle.cycles).toBe(1);
        expect(cycleTableTotals(rows, idle).feesCents).toBe(100);
    });
    it('three-line savings: other is rounded from its own exact sum', () => {
        const row = (date: string, exact: number): QualityRow => ({ id: date, account: 'schwab', symbol: 'QQQI',
            date, qty: 1, price: 49, iexVwap: null, vsOpenPct: null, vsClosePct: null, typical: null,
            vsTypicalPct: null, vsIexPct: null, limit: 5025, withinLimit: true, plan: true,
            savingsCents: Math.round(exact), savingsExactCents: exact, limitBasis: 'saved' });
        const s = summarizeQuality([row('2027-01-11', 10.4), row('2027-01-19', 10.4), row('2027-01-25', 10.4)], [], 1,
            [{ date: '2027-01-11', end: '2027-01-15', ended: true }, { date: '2027-01-19', end: '2027-01-22', ended: false }]);
        expect(s.savingsCents).toBe(31);
        expect(s.endedSavingsCents).toBe(10);
        expect(s.openSavingsCents).toBe(10);
        expect(s.otherSavingsCents).toBe(10); // not 31-10-10=11
    });
    it('a fill inside a cross-cycle window is attributed to the window cycle', () => {
        const row: QualityRow = { id: 'f1', account: 'schwab', symbol: 'QQQI', date: '2027-02-10', qty: 5, price: 49,
            iexVwap: null, vsOpenPct: null, vsClosePct: null, typical: null, vsTypicalPct: null, vsIexPct: null,
            limit: 5025, withinLimit: true, plan: true, savingsCents: 500, savingsExactCents: 500, limitBasis: 'saved' };
        const { cycles, total } = qualityByCycle([row], [], ['2027-02-08'],
            (d) => (d < '2027-02-09' ? '2027-01' : '2027-02'),
            [{ date: '2027-02-08', end: '2027-02-12', ended: true }]);
        expect(total.endedSavingsCents).toBe(500);
        const jan = cycles.find((c) => c.key === '2027-01')!;
        expect(jan.endedSavingsCents).toBe(500);
        expect(jan.otherSavingsCents).toBe(0);
        expect(cycles.find((c) => c.key === '2027-02')).toBeUndefined();
    });
    it('savings exact decimal, negative half rounds away from zero', () => {
        const rows = qualityRows([{ id: 'f1', account: 'schwab', symbol: 'QQQI', date: '2027-01-11', qty: 1, price: 50.125 }],
            { QQQI: [{ date: '2027-01-11', open: 50, high: 51, low: 49, close: 50 }] }, new Map(), () => 'etf', () => true,
            new Map([['f1', { limit: 5025, shares: 1 }]]));
        expect(rows[0].savingsExactCents).toBe(-12.5);
        expect(rows[0].savingsCents).toBe(-13);
    });
});

describe('presentation render tests (C3 / A1 / A2 / B4 / B5)', () => {
    it('C3 boundary week shows the frozen 265 budget and 245 paid', () => {
        const ticket = { date: '2027-02-08', symbol: 'QQQI', budgetCents: 26_500,
            legs: [{ limit: 5015, hundredths: 500, reserved: 25_075, duration: 'Day' as const, state: 'open' as const, fills: ['f1'] }] };
        const state = boundaryLastState({ choice: 'split', ticket,
            executions: [{ id: 'f1', date: '2027-02-08', symbol: 'QQQI', qty: 5, price: 49, spent: 24_500 }],
            activityPaidCents: 24_500 });
        expect(state).toMatchObject({ executed: true, frozenBudgetCents: 26_500, paidCents: 24_500, heldCents: 0 });
        const usd = (c: number) => `$${(c / 100).toFixed(2)}`;
        const html = render(<BoundaryChoice last="2月8日" d1="2月9日" choice="split" locked={false} lockAt="x" busy={false}
            onChoose={() => {}}
            lastLabel={`一月最后一笔已完成 · 执行时预算 ${usd(state.frozenBudgetCents!)} · 实付 ${usd(state.paidCents)}`}
            d1Label="二月第一笔 $200.00"
            detail={`原均分 $200.00 · 执行时预算 ${usd(state.frozenBudgetCents!)} · 预留 $250.75 · 实付 ${usd(state.paidCents)} · 仍预留 ${usd(state.heldCents)}`} />);
        expect(html).toContain('$265.00');
        expect(html).toContain('$245.00');
        expect(html).toContain('data-boundary-detail');
    });
    it('A1 sign-up closed renders no form', async () => {
        const before = process.env.DISABLE_SIGNUP;
        process.env.DISABLE_SIGNUP = 'true';
        try {
            const html = render(await SignUpPage());
            expect(html).toContain('注册已关闭');
            expect(html).not.toContain('<form');
            expect(html).not.toContain('type="password"');
        } finally {
            if (before === undefined) delete process.env.DISABLE_SIGNUP; else process.env.DISABLE_SIGNUP = before;
        }
    });
    it('A2 wrong password then success dismisses the error toast', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        signIn.mockReset();
        signIn.mockResolvedValueOnce({ success: false, error: 'bad' }).mockResolvedValueOnce({ success: true });
        sonner.error.mockClear(); sonner.dismiss.mockClear();
        const div = document.createElement('div');
        const root = createRoot(div);
        await act(async () => { root.render(
            <NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC"><SignInForm signUpClosed /></NextIntlClientProvider>); });
        const set = (name: string, value: string) => {
            const input = div.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
            input.dispatchEvent(new window.Event('input', { bubbles: true }));
            input.dispatchEvent(new window.Event('change', { bubbles: true }));
        };
        await act(async () => { set('email', 'a@b.co'); set('password', 'wrong-password'); });
        const form = div.querySelector('form')!;
        await act(async () => { form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
        expect(sonner.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ id: 'auth-error' }));
        await act(async () => { form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
        expect(signIn).toHaveBeenCalledTimes(2);
        expect(sonner.dismiss).toHaveBeenCalledWith('auth-error');
        await act(async () => { root.unmount(); });
        expect(sonner.dismiss).toHaveBeenCalledWith('auth-error');
    });
    it('B4/B5 gate renders warnings and no copy buttons; cleared gate restores them', () => {
        const order = { ok: true as const, mode: 'whole' as const, cap: 5025, n: 3, nCap: 3, L: 5025, reserved: 15_075, est: 15_000, tight: false };
        const gated = render(<>
            <OrderBox order={order} index={0} symbol="QQQI" priceCents={5000} ladder={false}
                gate={{ kind: 'cash_unknown', reservedCents: 15_075 }} actionable amountCents={20_000} />
            <OrderGatePanel cashUnknown actionUnknown reservedCents={15_075} account="schwab" source="schwab_csv"
                brokerName="嘉信 CSV" referenceDate="2027-01-11" priceSource="手填参考价"
                attestSource="" attested={false} actionLine={null} onRefresh={() => {}}
                onAttestSource={() => {}} onAttestChecked={() => {}} />
        </>);
        expect(gated).toContain('data-guard="cash_unknown"');
        expect(gated).toContain('data-guard="action_unknown"');
        expect(gated).toContain('暂不提供复制');
        expect(gated).not.toContain('点一下复制');
        const clear = render(<OrderBox order={order} index={0} symbol="QQQI" priceCents={5000} ladder={false}
            gate={null} actionable amountCents={20_000} />);
        expect(clear).toContain('点一下复制');
        expect(clear).toContain('50.25');
    });
});
