// Browser side of /api/background: the same server functions, called without going through the App Router (see
// lib/background/registry.ts for why). Each export has the server function's own signature and result.
import type { BackgroundFns, BackgroundName } from '@/lib/background/registry';
import { fromWire, toWire } from '@/lib/background/wire';

export const BACKGROUND_URL = '/api/background';
/** Window event fired when a call fails (non-2xx or network): components/shell/BackgroundErrorNotice.tsx shows it. */
export const BACKGROUND_ERROR_EVENT = 'openstock:background-error';
export type BackgroundErrorDetail = { name: string; status: number; reason: string };

/** A failed call. `status` 0 is a network failure. Callers that fall back to a default must tell "failed" apart from
 *  "nothing there" (test report BUG-02/03): check `instanceof BackgroundError`. */
export class BackgroundError extends Error {
    constructor(readonly fn: string, readonly status: number, readonly reason: string) {
        super(`${fn}: ${status}${reason ? ` ${reason}` : ''}`);
        this.name = 'BackgroundError';
    }
}

function report(detail: BackgroundErrorDetail) {
    if (typeof window === 'undefined') return;
    console.error(`[background] ${detail.name} failed: ${detail.status || 'network'} ${detail.reason}`);
    try { window.dispatchEvent(new CustomEvent<BackgroundErrorDetail>(BACKGROUND_ERROR_EVENT, { detail })); } catch { /* old browser */ }
}

async function call<N extends BackgroundName>(name: N, args: Parameters<BackgroundFns[N]>): Promise<Awaited<ReturnType<BackgroundFns[N]>>> {
    let res: Response;
    try {
        res = await fetch(BACKGROUND_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: toWire({ name, args }), cache: 'no-store' });
    } catch (e) {
        report({ name, status: 0, reason: e instanceof Error ? e.message : 'network' });
        throw new BackgroundError(name, 0, 'network');
    }
    if (!res.ok) {
        const reason = await res.json().then((b: { error?: unknown }) => (typeof b?.error === 'string' ? b.error : ''), () => '');
        report({ name, status: res.status, reason });
        throw new BackgroundError(name, res.status, reason);
    }
    return fromWire(await res.text()) as Awaited<ReturnType<BackgroundFns[N]>>;
}

const bind = <N extends BackgroundName>(name: N) => (...args: Parameters<BackgroundFns[N]>) => call(name, args);

export const getRegretPrompt = bind('getRegretPrompt');
export const markWatchRecoveryAsked = bind('markWatchRecoveryAsked');
export const getBoundaryChoices = bind('getBoundaryChoices');
export const fetchAllocation = bind('fetchAllocation');
export const fetchBaseRates = bind('fetchBaseRates');
export const fetchExposure = bind('fetchExposure');
export const fetchOrderQuote = bind('fetchOrderQuote');
export const fetchReference = bind('fetchReference');
export const getCalendarExtras = bind('getCalendarExtras');
export const getIntraday = bind('getIntraday');
export const getWatchData = bind('getWatchData');
export const getCompanyRelations = bind('getCompanyRelations');
export const searchStocks = bind('searchStocks');
export const getFundingState = bind('getFundingState');
export const getOrderGuide = bind('getOrderGuide');
export const getOrderSettings = bind('getOrderSettings');
export const saveOrderSettings = bind('saveOrderSettings');
export const checkPolicyEtf = bind('checkPolicyEtf');
export const getEtfPreCheck = bind('getEtfPreCheck');
export const getPolicyState = bind('getPolicyState');
export const listStoredSymbols = bind('listStoredSymbols');
export const checkTiingoConnection = bind('checkTiingoConnection');
export const testIbkrConnection = bind('testIbkrConnection');
export const syncIbkrNow = bind('syncIbkrNow');
export const pullNow = bind('pullNow');
export const saveWatchLayout = bind('saveWatchLayout');
export const getWatchDrawings = bind('getWatchDrawings');
export const saveWatchDrawing = bind('saveWatchDrawing');
export const deleteWatchDrawing = bind('deleteWatchDrawing');
export const clearWatchDrawings = bind('clearWatchDrawings');
export const saveWatchTemplate = bind('saveWatchTemplate');
export const deleteWatchTemplate = bind('deleteWatchTemplate');
export const getFundamentalSeries = bind('getFundamentalSeries');
export const getGridPage = bind('getGridPage');
