// Browser side of /api/background: the same server functions, called without going through the App Router (see
// lib/background/registry.ts for why). Each export has the server function's own signature and result.
import type { BackgroundFns, BackgroundName } from '@/lib/background/registry';
import { fromWire, toWire } from '@/lib/background/wire';

export const BACKGROUND_URL = '/api/background';

async function call<N extends BackgroundName>(name: N, args: Parameters<BackgroundFns[N]>): Promise<Awaited<ReturnType<BackgroundFns[N]>>> {
    const res = await fetch(BACKGROUND_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: toWire({ name, args }), cache: 'no-store' });
    if (!res.ok) throw new Error(`${name}: ${res.status}`);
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
