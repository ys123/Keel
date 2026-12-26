// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/messages/en.json';
import zh from '@/messages/zh.json';
import { archivePortfolio, deletePortfolio, type PortfolioRow } from '@/lib/actions/portfolio.actions';

const spies = vi.hoisted(() => ({ update: vi.fn(async () => ({ ok: true })), add: vi.fn(async () => ({ ok: true })), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: spies.refresh }) }));
vi.mock('@/lib/actions/portfolio.actions', () => ({ updatePortfolio: spies.update, createPortfolio: vi.fn(), archivePortfolio: vi.fn(), deletePortfolio: vi.fn(), exportPortfolioCsv: vi.fn() }));
vi.mock('@/lib/actions/ledger.actions', () => ({ addManualFill: spies.add, addManualCashFlow: vi.fn() }));
import PortfolioCard from '@/components/profile/PortfolioCard';
import ManualEntryForm from '@/components/ledger/ManualEntryForm';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); vi.clearAllMocks(); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const portfolio: PortfolioRow = { id: 'schwab', name: 'ETF', source: 'schwab_csv', role: 'etf', currency: 'USD', order: 0, archivedAt: null,
    records: 3, accountValueCents: 107000, cashCents: 0, totalReturnCents: 7000, statementCashCents: null, reconciled: null,
    holdings: [], connected: false, dividendsNetCents: 7000, reinvestedCents: 7000, reinvestmentCount: 1 };
const render = async (locale: 'en' | 'zh', node: React.ReactNode) => {
    await act(async () => { root.render(<NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : zh} timeZone="UTC">{node}</NextIntlClientProvider>); });
};
const select = (testId: string) => host.querySelector<HTMLSelectElement>(`[data-testid="${testId}"]`)!;
const change = async (s: HTMLSelectElement, value: string) => { await act(async () => { s.value = value; s.dispatchEvent(new Event('change', { bubbles: true })); }); };

describe('reinvestment UI', () => {
    it.each(['en', 'zh'] as const)('shows three ETF modes, recorded amounts, submits chosen mode and disallows DCA for other roles (%s)', async locale => {
        await render(locale, <PortfolioCard portfolios={[portfolio]} />);
        expect([...select('portfolio-reinvestment').options].map(o => o.value)).toEqual(['cash', 'drip', 'dca']);
        expect(select('portfolio-reinvestment').value).toBe('cash');
        expect(host.querySelector('[data-testid="portfolio-dividends"]')?.textContent).toContain('70.00');
        await change(select('portfolio-reinvestment'), 'dca');
        await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
        expect(spies.update).toHaveBeenCalledWith('schwab', expect.objectContaining({ reinvestmentMode: 'dca' }));
        await change(select('portfolio-role'), 'record');
        expect([...select('portfolio-reinvestment').options].map(o => o.value)).toEqual(['cash', 'drip']);
        expect(select('portfolio-reinvestment').value).toBe('cash');
    });
    it.each(['en', 'zh'] as const)('exposes the distinct manual entry checkbox in %s', async locale => {
        await render(locale, <ManualEntryForm portfolios={[portfolio]} />);
        const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
        expect(checkbox.checked).toBe(false);
        expect(checkbox.parentElement?.textContent).toContain((locale === 'en' ? en : zh).LedgerPage.reinvestment);
        await act(async () => checkbox.click());
        expect(checkbox.checked).toBe(true);
        await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
        expect(spies.add).toHaveBeenCalledWith(expect.objectContaining({ account: 'schwab', reinvestment: true }));
        expect(checkbox.checked).toBe(false);
    });
});

describe('portfolio confirmations', () => {
    it.each(['archive', 'delete'])('requires separate consent for %s and restores focus on Escape', async action => {
        await render('zh', <PortfolioCard portfolios={[portfolio]} />);
        const trigger = host.querySelector<HTMLButtonElement>(`[data-testid="portfolio-${action}"]`)!;
        await act(async () => { trigger.focus(); trigger.click(); });
        const dialog = document.querySelector('[role="alertdialog"]')!;
        expect(dialog.textContent).toContain('下单卡');
        expect(document.activeElement?.textContent).toBe('取消');
        const confirm = dialog.querySelectorAll('button')[1];
        if (action === 'archive') {
            expect(confirm.textContent).toBe('归档');
            expect(dialog.querySelector('input')).toBeNull();
        } else {
            expect(confirm.textContent).toContain('删除');
            expect(confirm.disabled).toBe(true);
            expect(dialog.querySelector('input')).toBeTruthy();
        }
        await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        await vi.waitFor(() => expect(document.activeElement === trigger).toBe(true));
        expect(archivePortfolio).not.toHaveBeenCalled();
        expect(deletePortfolio).not.toHaveBeenCalled();
    });
});

describe('ETF cash rollover', () => {
    it.each(['en', 'zh'] as const)('exposes three opt-in choices and saves a reserve in cents (%s)', async locale => {
        await render(locale, <PortfolioCard portfolios={[portfolio]} />);
        const mode = select('portfolio-rollover');
        expect(mode.value).toBe('off');
        expect([...mode.options].map(o => o.value)).toEqual(['off', 'principal', 'all']);
        expect(select('portfolio-reserve')).toBeNull();
        await change(mode, 'all');
        const field = host.querySelector<HTMLInputElement>('[data-testid="portfolio-reserve"]')!;
        const type = (value: string) => act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await type('-10');
        expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
        await type('12.34');
        await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
        expect(spies.update).toHaveBeenCalledWith('schwab', expect.objectContaining({ rolloverMode: 'all', cashReserveCents: 1234 }));
        await change(select('portfolio-role'), 'record');
        expect(select('portfolio-rollover')).toBeNull();
    });
});
