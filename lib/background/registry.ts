import 'server-only';
// Server functions the browser calls on its own (on mount, on a timer, while typing), or long ones a click starts.
// They go over /api/background (lib/background/client.ts), never as server actions: a server action goes through the
// App Router's queue, and a navigation started while one is pending discards it and schedules a router refresh that
// can leave the navigation hanging. That was the "tabs and cards don't respond" bug of 2026-12-13. Each function
// keeps its own checks (signed-in user, input shape, rate limits): these are the same functions, only the transport changed.
import { checkTiingoConnection } from '@/lib/actions/api-keys.actions';
import { getRegretPrompt, markWatchRecoveryAsked } from '@/lib/actions/behavior.actions';
import { getBoundaryChoices } from '@/lib/actions/boundary.actions';
import { fetchAllocation, fetchBaseRates, fetchExposure, fetchOrderQuote, fetchReference } from '@/lib/actions/calculator.actions';
import { getCompanyRelations } from '@/lib/actions/company-relations.actions';
import { getCalendarExtras } from '@/lib/actions/calendar.actions';
import { getIntraday, getWatchData } from '@/lib/actions/chart.actions';
import { searchStocks } from '@/lib/actions/finnhub.actions';
import { getFundingState } from '@/lib/actions/funding.actions';
import { syncIbkrNow, testIbkrConnection } from '@/lib/actions/ibkr.actions';
import { getOrderGuide, getOrderSettings, saveOrderSettings } from '@/lib/actions/order-settings.actions';
import { checkPolicyEtf, getEtfPreCheck, getPolicyState } from '@/lib/actions/policy.actions';
import { listStoredSymbols } from '@/lib/actions/stored-symbols.actions';
import { pullNow } from '@/lib/actions/pull.actions';
import { deleteWatchTemplate, saveWatchLayout, saveWatchTemplate } from '@/lib/actions/watch-layout.actions';
import { getGridPage } from '@/lib/actions/grid.actions';
import { clearWatchDrawings, deleteWatchDrawing, getWatchDrawings, saveWatchDrawing } from '@/lib/actions/watch-drawings.actions';
import { getFundamentalSeries } from '@/lib/actions/fundamental-series.actions';

export const BACKGROUND = {
    getRegretPrompt, markWatchRecoveryAsked, getBoundaryChoices,
    fetchAllocation, fetchBaseRates, fetchExposure, fetchOrderQuote, fetchReference,
    getCalendarExtras, getIntraday, getWatchData, searchStocks, getFundingState,
    getOrderGuide, getOrderSettings, saveOrderSettings,
    checkPolicyEtf, getEtfPreCheck, getPolicyState, listStoredSymbols,
    // R68: saved on a 500 ms debounce while the watch page is used
    saveWatchLayout,
    // R70: drawings, read when the single chart's symbol changes and written on each finished line, drag or delete
    getWatchDrawings, saveWatchDrawing, deleteWatchDrawing, clearWatchDrawings,
    // R79: chart templates, saved or deleted by a click
    saveWatchTemplate, deleteWatchTemplate,
    // R76: a stock's quarterly fundamentals for the watch chart (Alpha Vantage at most weekly per symbol)
    getFundamentalSeries,
    // R77: a stock's 13F holders and peers, read when its "Owners & peers" tab is opened
    getCompanyRelations,
    // R73: the grid's page, read when the grid opens, on paging and sorting, and every few seconds while a source fills
    getGridPage,
    // Started by a button but can run for 30 s or more (Tiingo check, IBKR Flex, provider pulls): the user may well
    // switch tabs meanwhile, which would hit the same router race
    checkTiingoConnection, testIbkrConnection, syncIbkrNow, pullNow,
};

export type BackgroundFns = typeof BACKGROUND;
export type BackgroundName = keyof BackgroundFns;
export const isBackgroundName = (name: unknown): name is BackgroundName => typeof name === 'string' && Object.prototype.hasOwnProperty.call(BACKGROUND, name);
