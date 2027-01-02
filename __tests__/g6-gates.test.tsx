import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import zh from '@/messages/zh.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/actions/receipt.actions', () => ({ saveReceiptCheck: vi.fn(async () => true) }));
vi.mock('@/lib/actions/order-settings.actions', () => ({ reconcileOrderLeg: vi.fn(async () => true) }));
const fmt = (ns: Record<string, unknown>) => (key: string, vals: Record<string, unknown> = {}) => {
    let node: unknown = ns;
    for (const part of key.split('.')) node = (node as Record<string, unknown>)?.[part];
    return String(node ?? key).replace(/\{(\w+)(?:,[^}]*)?\}/g, (_, k: string) => String(vals[k] ?? ''));
};
vi.mock('next-intl/server', () => ({
    getTranslations: async (ns: string) => fmt((zh as unknown as Record<string, Record<string, unknown>>)[ns]),
    getLocale: async () => 'zh',
    getTimeZone: async () => 'UTC',
}));

import { cardGate, importState } from '@/lib/order-guard';
import { ticketHold, ticketStatus, type Execution, type Ticket } from '@/lib/order-ticket';
import { ledgerFilters, recordMatches, type ListedEntry } from '@/lib/ledger/record-filters';
import { buildView, type PortfolioInput } from '@/lib/ledger/dashboard-model';
import { valueLedger, type ValueEntry } from '@/lib/ledger/value';
import { valuationNotes } from '@/lib/valuation-check';
import OrderTickets from '@/components/calculator/OrderTickets';
import LedgerDashboard from '@/components/ledger/LedgerDashboard';
import ReviewOverview from '@/components/review/ReviewOverview';
import type { OrderGuide } from '@/lib/actions/order-settings.actions';
import type { ReturnPeriod } from '@/lib/review/overview';

const render = (node: React.ReactNode) => renderToString(
    <NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{node}</NextIntlClientProvider>);

describe('G6 B4/B5 execution gates (behaviour tightening)', () => {
    it('unknown cash blocks copy/mark even when never imported; known cash passes', () => {
        expect(cardGate({ importState: importState(null, '2027-01-11'), reservedCents: 15_075, cashCents: null }))
            .toEqual({ kind: 'cash_unknown', reservedCents: 15_075 });
        // manual bookkeeping with ledger cash evidence is fine without a CSV import
        expect(cardGate({ importState: importState(null, '2027-01-11'), reservedCents: 15_075, cashCents: 100_000 })).toBeNull();
        // exact cover passes, one cent short still blocks
        expect(cardGate({ importState: importState('2027-01-10', '2027-01-11'), reservedCents: 15_075, cashCents: 15_075 })).toBeNull();
        expect(cardGate({ importState: importState('2027-01-10', '2027-01-11'), reservedCents: 15_075, cashCents: 15_074 })?.kind).toBe('cash_short');
    });

    it('unverified corporate action blocks; attested/verified passes; stale import still wins', () => {
        const ok = importState('2027-01-10', '2027-01-19');
        expect(cardGate({ importState: ok, reservedCents: 20_100, cashCents: 85_300, actionUnknown: true }))
            .toEqual({ kind: 'action_unknown', reservedCents: 20_100 });
        expect(cardGate({ importState: ok, reservedCents: 20_100, cashCents: 85_300, actionUnknown: false })).toBeNull();
        expect(cardGate({ importState: { state: 'stale', days: 40 }, reservedCents: 1, cashCents: null, actionUnknown: true })?.kind).toBe('import_stale');
        expect(cardGate({ importState: ok, reservedCents: 1, cashCents: null, actionUnknown: true })?.kind).toBe('cash_unknown');
    });

    it('the card shows the gate beside the order with import/manual paths, and the action check beside copy', () => {
        // Gate panel extracted to OrderGatePanel; true rendering is covered in fix2-c-presentation.test.tsx.
        const src = readFileSync('components/calculator/OrderGatePanel.tsx', 'utf8');
        expect(src).toContain('data-guard="cash_unknown"');
        expect(src).toContain('data-guard="action_unknown"');
        expect(src).toContain('entryHref');
        // the unknown-action note no longer lives only under the parameter label far below the copy buttons
        expect(readFileSync('components/calculator/Calculator.tsx', 'utf8'))
            .not.toContain("{fetched?.adjustmentUnknown && <small>{t('actionUnknown')}</small>}");
    });
});

describe('G6 C1/B-10/C-19 ticket states', () => {
    const ticket: Ticket = { date: '2027-01-11', symbol: 'QQQI', budgetCents: 20_000,
        legs: [{ limit: 5025, hundredths: 300, reserved: 15_075, duration: 'Day', state: 'open', fills: [] }] };
    const fill: Execution = { id: 'f1', date: '2027-01-11', symbol: 'QQQI', qty: 3, price: 49, spent: 14_700 };

    it('a posted but unlinked fill is "posted, awaiting link"; the reservation is NOT released by importing', () => {
        const s = ticketStatus(ticket, [fill]);
        expect(s.status).toBe('posted_unlinked');
        expect(s.candidateCents).toBe(14_700);
        expect(s.held).toBe(15_075);
        expect(ticketHold(ticket, [fill])).toBe(15_075);
    });

    it('waiting / partial / finished are distinct', () => {
        expect(ticketStatus(ticket, []).status).toBe('waiting');
        const partial: Ticket = { ...ticket, legs: [{ ...ticket.legs[0], fills: ['f1'] }] };
        const one: Execution = { ...fill, qty: 1, spent: 4_900 };
        expect(ticketStatus(partial, [one]).status).toBe('partial');
        expect(ticketStatus(partial, [one]).held).toBe(10_050);
        const done: Ticket = { ...ticket, legs: [{ ...ticket.legs[0], fills: ['f1'] }] };
        expect(ticketStatus(done, [fill]).status).toBe('finished');
        expect(ticketStatus(done, [fill]).held).toBe(0);
        // a fill claimed by another ticket is not a candidate here
        expect(ticketStatus(ticket, [fill], new Set(['f1'])).status).toBe('waiting');
    });

    it('the ticket card says posted-awaiting-link instead of awaiting receipt, with the link action first', () => {
        const guide = { account: 'schwab', source: 'schwab_csv', buyDate: '2027-01-11', tickets: [ticket], executions: [fill],
            reservations: { '2027-01-11': 15_075 } } as unknown as OrderGuide;
        const html = render(<OrderTickets guide={guide} refresh={() => {}} />);
        expect(html).toContain('已入账，待关联');
        expect(html).toContain('$147.00');
        expect(html).not.toContain('等待回单');
    });

    it('step 3 and the regret question wait for the link, not just the posting', () => {
        const src = readFileSync('components/calculator/Calculator.tsx', 'utf8');
        expect(src).toContain('stepFilledPending');
        expect(src).toMatch(/regret && !ticketPending/);
    });
});

describe('G6 C3 boundary week frozen budget', () => {
    it('the boundary row reads the frozen budget from the ticket and says unrecorded for old tickets', () => {
        const src = readFileSync('components/calculator/Calculator.tsx', 'utf8');
        expect(src).toContain('budgetCents: C');
        expect(src).toContain('boundaryLastDone');
        expect(src).toContain('budgetNotRecorded');
        const actions = readFileSync('lib/actions/order-settings.actions.ts', 'utf8');
        expect(actions).toContain('budgetCents');
    });
});

const dep = (date: string, cents: number): ValueEntry & { id: string } => ({ id: `d${date}`, kind: 'cash_flow', postedDate: date, effectiveDate: date, amountCents: cents, action: 'Deposit', type: 'deposit' });
const buy = (date: string, symbol: string, qty: number, cents: number): ValueEntry & { id: string } => ({ id: `b${date}`, kind: 'fill', postedDate: date, effectiveDate: date, amountCents: -cents, action: 'Buy', symbol, qty });

function viewOf(entries: (ValueEntry & { id: string })[], prices: Record<string, number | null>) {
    const input: PortfolioInput = {
        id: 'schwab', name: '嘉信', source: 'schwab_csv', role: 'etf', index: 0,
        entries, value: valueLedger(entries, prices), history: [], reconcileHistory: [], check: 'notReconciled', came: { kind: 'manual' },
    };
    return buildView({ key: 'schwab', name: '嘉信', source: 'schwab_csv', list: [input], closes: {}, asOf: '2027-01-08', today: '2027-01-11',
        quality: [], isStock: () => false, nextEx: {} });
}

describe('G6 D1 missing price presentation', () => {
    it('composition holdings are unknown (not $0) and the two cutoffs are carried', () => {
        const v = viewOf([dep('2027-01-08', 100_000), buy('2027-01-11', 'QQQI', 3, 14_700)], { QQQI: null });
        expect(v.composition.find((c) => c.kind === 'holdings')?.cents).toBeNull();
        expect(v.composition.find((c) => c.kind === 'cash')?.cents).toBe(85_300);
        expect(v.missingSymbols).toEqual(['QQQI']);
        expect(v.recordsThrough).toBe('2027-01-11');
        expect(v.valueCents).toBeNull();
        expect(v.investedSharePct).toBeNull();
    });

    it('the dashboard hides the unreliable share instead of ETF 0% / cash 100%', async () => {
        const v = viewOf([dep('2027-01-08', 100_000), buy('2027-01-11', 'QQQI', 3, 14_700)], { QQQI: null });
        const html = render(await LedgerDashboard({ view: v, profileHref: '/profile', receivable: 0, reserved: 0, plan: true }));
        expect(html).toContain('2027-01-11');
        expect(html).toContain('2027-01-08');
        expect(html).toContain('$853.00');
        expect(html).not.toContain('>100%<');
        expect(html).not.toMatch(/data-composition="holdings"[^<]*\$0/);
    });
});

describe('G6 C-16 cash card double-counted unsettled proceeds', () => {
    it('settled 70 + receivable 40 shows usable 70, not 30', async () => {
        const entries = [dep('2027-01-08', 11_000), buy('2027-01-08', 'QQQI', 1, 4_000)];
        const v = viewOf(entries, { QQQI: 50 });
        expect(v.cashCents).toBe(7_000); // book cash already excludes the unsettled 40
        const html = render(await LedgerDashboard({ view: v, profileHref: '/profile', receivable: 4_000, reserved: 0, plan: true }));
        expect(html).toContain('$70.00');
        expect(html).toContain('$40.00');
        expect(html).not.toContain('$30.00');
    });
});

describe('G6 C-17 contribution links match the symbol exactly', () => {
    const row = (symbol: string): ListedEntry => ({ id: symbol, account: 'schwab', portfolioName: '嘉信', kind: 'fill', symbol,
        postedDate: '2027-01-11', effectiveDate: '2027-01-11', amountCents: -100, action: 'Buy', description: `Buy ${symbol}`, qty: 1, price: 1, feesCents: 0, source: 'schwab_csv' } as ListedEntry);

    it('exact=1 keeps QQQ from matching QQQI; manual search stays fuzzy', () => {
        const exact = ledgerFilters(new URLSearchParams('symbol=QQQ&exact=1'));
        expect(recordMatches(row('QQQI'), null, exact)).toBe(false);
        expect(recordMatches(row('QQQ'), null, exact)).toBe(true);
        const fuzzy = ledgerFilters(new URLSearchParams('symbol=QQQ'));
        expect(recordMatches(row('QQQI'), null, fuzzy)).toBe(true);
    });

    it('review contribution links carry exact=1', () => {
        const period: ReturnPeriod = { key: 'all', from: '2027-01-08', to: '2027-02-08', start: 0, end: 102_000, funding: 100_000,
            profit: 2_000, sources: [{ kind: 'holding', symbol: 'QQQ', cents: 1_000 }], xirr: 0.2626, income: 0, fees: 0, reinvested: 0,
            flow: [{ date: '2027-01-08', cents: 100_000 }] };
        const html = render(<ReviewOverview periods={[period]} quality={null} cycles={null} blocked={false} />);
        expect(html).toContain('symbol=QQQ');
        expect(html).toContain('exact=1');
    });
});

describe('G6 C-26 stale valuation / unverified split markers', () => {
    it('flags stale and missing prices and splits with no ledger corporate-action entry', () => {
        const notes = valuationNotes({
            valuationDate: '2027-02-08',
            held: [
                { symbol: 'QQQI', priceDate: '2027-01-25', stale: true },
                { symbol: 'SCHD', priceDate: null, stale: true },
                { symbol: 'VOO', priceDate: '2027-02-08', stale: false },
            ],
            splits: [
                { symbol: 'QQQI', date: '2027-01-20', factor: 2 },
                { symbol: 'VOO', date: '2027-01-15', factor: 3 },
            ],
            corporateActions: [{ symbol: 'VOO', date: '2027-01-15' }],
        });
        expect(notes.stale).toEqual([{ symbol: 'QQQI', priceDate: '2027-01-25' }]);
        expect(notes.missing).toEqual(['SCHD']);
        expect(notes.unverifiedSplits).toEqual([{ symbol: 'QQQI', date: '2027-01-20', factor: 2 }]);
    });

    it('the review summary shows the marker instead of a silent conclusion', () => {
        const period: ReturnPeriod = { key: 'all', from: '2027-01-08', to: '2027-02-08', start: 0, end: 102_000, funding: 100_000,
            profit: 2_000, sources: [], xirr: 0.2626, income: 0, fees: 0, reinvested: 0, flow: [] };
        const html = render(<ReviewOverview periods={[period]} quality={null} cycles={null} blocked={false}
            valuation={{ valuationDate: '2027-02-08', stale: [{ symbol: 'QQQI', priceDate: '2027-01-25' }], missing: [], unverifiedSplits: [{ symbol: 'QQQI', date: '2027-01-20', factor: 2 }] }} />);
        expect(html).toContain('data-valuation-note');
        expect(html).toContain('2027-01-25');
        expect(html).toContain('2027-01-20');
    });
});

describe('G6 D4 denominators are shown with the amounts', () => {
    it('profit expands to profit ÷ net contributions and XIRR names its interval', () => {
        const period: ReturnPeriod = { key: 'all', from: '2027-01-08', to: '2027-02-08', start: 0, end: 102_000, funding: 100_000,
            profit: 2_000, sources: [], xirr: 0.2626, income: 0, fees: 0, reinvested: 0, flow: [{ date: '2027-01-08', cents: 100_000 }] };
        const html = render(<ReviewOverview periods={[period]} quality={null} cycles={null} blocked={false} />);
        expect(html).toContain('+$20.00');
        expect(html).toContain('2.00%');
        expect(html).toContain('$1,000.00');
        expect(html).toContain('31');
        expect(html).toContain('26.26%');
    });
});
