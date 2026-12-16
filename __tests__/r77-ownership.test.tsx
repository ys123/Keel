// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';

const getCompanyRelations = vi.fn();
vi.mock('@/lib/background/client', () => ({ getCompanyRelations: (...a: unknown[]) => getCompanyRelations(...a) }));

import OwnershipTab from '@/components/stocks/OwnershipTab';
import { MAX_PEERS, TOP_HOLDERS, parseInstitutionalHoldings, parsePeers } from '@/lib/company/relations';

// R77 (B291, B292): a stock's 13F holders and peers

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Shape measured on the Alpha Vantage free key (MSFT, 2026-12-16)
const AV = {
    symbol: 'MSFT', total_institutional_holders: '6751', total_institutional_ownership_percentage: '86%',
    holders_with_increased_holdings: '3260', holders_with_decreased_holdings: '3087',
    holdings: [
        { holder_name: 'BLACKROCK', shares_held: '607119181', shares_changed: '-247932', shares_changed_percentage: '-0.04%', change_type: 'decreased', last_reported: '2026-09-30' },
        { holder_name: 'VANGUARD GROUP INC', shares_held: '717942580', shares_changed: '15955898', shares_changed_percentage: '2.27%', change_type: 'increased', last_reported: '2025-12-31' },
        ...Array.from({ length: 30 }, (_, i) => ({ holder_name: `FUND ${i}`, shares_held: String(1000 - i), shares_changed: '0', shares_changed_percentage: '0%', change_type: 'unchanged', last_reported: '2026-09-30' })),
        { holder_name: '', shares_held: '1' },
        { holder_name: 'NEW CO', shares_held: '5000000', shares_changed: '5000000', shares_changed_percentage: 'None', change_type: 'new', last_reported: '2026-09-30' },
    ],
};

describe('parsing', () => {
    it('keeps the 20 largest holders, largest first, with the quarterly change', () => {
        const p = parseInstitutionalHoldings(AV)!;
        expect(p.holders).toHaveLength(TOP_HOLDERS);
        expect(p.holders[0]).toMatchObject({ name: 'VANGUARD GROUP INC', shares: 717942580, change: 15955898, changePct: 2.27, changeType: 'increased', reported: '2025-12-31' });
        expect(p.holders[1].name).toBe('BLACKROCK');
        expect(p.holders[2]).toMatchObject({ name: 'NEW CO', changeType: 'new', changePct: null });
        expect(p).toMatchObject({ totalHolders: 6751, ownershipPct: 86, holdersIncreased: 3260, holdersDecreased: 3087 });
    });
    it('no holdings (an error body, {} or a premium note) is null', () => {
        expect(parseInstitutionalHoldings({})).toBeNull();
        expect(parseInstitutionalHoldings({ Information: 'premium endpoint' })).toBeNull();
        expect(parseInstitutionalHoldings({ holdings: [] })).toBeNull();
    });
    it('peers drop the symbol itself, junk and duplicates, at most 12', () => {
        expect(parsePeers(['MSFT', 'orcl', 'NOW', 'NOW', '<x>', 3, 'CRWD'], 'msft')).toEqual(['ORCL', 'NOW', 'CRWD']);
        expect(parsePeers(Array.from({ length: 30 }, (_, i) => `P${i}`), 'X')).toHaveLength(MAX_PEERS);
        expect(parsePeers({ error: 'x' }, 'X')).toBeNull();
    });
});

let host: HTMLDivElement;
let root: Root;
const render = async (ui: React.ReactNode) => {
    await act(async () => root.render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">{ui}</NextIntlClientProvider>));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
beforeEach(() => {
    getCompanyRelations.mockReset();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('B292 the tab', () => {
    it('lists holders and clickable peers that open the peer\'s watch view', async () => {
        getCompanyRelations.mockResolvedValue({ institutions: parseInstitutionalHoldings(AV), peers: ['ORCL', 'NOW'] });
        await render(<OwnershipTab symbol="MSFT" />);
        expect(getCompanyRelations).toHaveBeenCalledWith('MSFT');
        expect(host.querySelectorAll('[data-ownership-institutions] tbody tr')).toHaveLength(TOP_HOLDERS);
        expect(host.textContent).toContain('VANGUARD GROUP INC');
        const links = [...host.querySelectorAll<HTMLAnchorElement>('[data-peer]')];
        expect(links.map((a) => a.getAttribute('href'))).toEqual(['/stocks/ORCL?view=watch', '/stocks/NOW?view=watch']);
    });
    it('a failed peers request hides the peers block without a message; holders still show', async () => {
        getCompanyRelations.mockResolvedValue({ institutions: parseInstitutionalHoldings(AV), peers: null });
        await render(<OwnershipTab symbol="AMD" />);
        expect(host.querySelector('[data-ownership-peers]')).toBeNull();
        expect(host.querySelector('[data-ownership-institutions]')).not.toBeNull();
    });
    it('B291: no holders source (no key, plan) leaves the holders table out; peers alone show', async () => {
        getCompanyRelations.mockResolvedValue({ institutions: null, peers: ['AMD'] });
        await render(<OwnershipTab symbol="NVDA" />);
        expect(host.querySelector('[data-ownership-institutions]')).toBeNull();
        expect(host.querySelector('[data-peer="AMD"]')).not.toBeNull();
    });
    it('the request itself failing shows one quiet line, no error', async () => {
        getCompanyRelations.mockRejectedValue(new Error('500'));
        await render(<OwnershipTab symbol="INTC" />);
        expect(host.querySelector('[data-ownership="empty"]')).not.toBeNull();
        expect(host.querySelector('[data-ownership-peers]')).toBeNull();
    });
    it('is read once per symbol for the page\'s life (switching tabs back does not ask again)', async () => {
        getCompanyRelations.mockResolvedValue({ institutions: null, peers: ['AMD'] });
        await render(<OwnershipTab symbol="QCOM" />);
        act(() => root.unmount());
        root = createRoot(host);
        await render(<OwnershipTab symbol="QCOM" />);
        expect(getCompanyRelations).toHaveBeenCalledTimes(1);
    });
});
