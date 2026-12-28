import { visibleEntries } from '@/lib/ledger/visible';
import 'server-only';
import { getPortfolios, portfolioNames } from '@/lib/portfolio';
// R27: everything one chart needs for one symbol and one user, read on the server. The series math is in
// lib/chart/series.ts; this file only gathers bars, the ledger, confirmed events and earnings dates.

import { connectToDatabase } from '@/database/mongoose';
import { cashFlowModel, fillModel } from '@/database/models/ledger.model';
import { calendarEventModel } from '@/database/models/events-calendar.model';
import { userPrefModel } from '@/database/models/user-pref.model';
import { getDailyBarsResult } from '@/lib/market/daily-bars';
import { getEarningsDates } from '@/lib/actions/finnhub.actions';
import { isFund } from '@/lib/market/is-fund';
import { volatilityRatio, REFERENCE_SYMBOL } from '@/lib/base-rates';
import { distributionDay, isWithholding, valueLedger, type ValueEntry } from '@/lib/ledger/value';
import { addDays, nowInNewYork } from '@/lib/nyse-calendar';
import {
    BAND_LOOKBACK, DEFAULT_WITHHOLDING, buildSeries, dividendMarkers, splitAdjusted, splitMarkers, stdev, validWithholding,
    volatilityBand, withholdingCheck, type Band, type ChartPoint, type DistributionFlow, type DividendMarker, type SeriesBar, type SplitMarker,
} from '@/lib/chart/series';
import type { EventType } from '@/lib/events/types';
import { keepByExDate, keptPayments } from '@/lib/review/withholding';

export type FillMarker = { date: string; qty: number; price: number; account: string };
export type EventMarker = { date: string; type: EventType; quote: string; url: string };

export type ChartData = {
    symbol: string;
    isFund: boolean;
    points: ChartPoint[];         // daily, whole stored history
    withholding: number;          // the user's rate, 0 to 0.3
    keptCount: number;            // R47: ex-dates whose after-tax reinvestment is the ledger's actual k, not 1 − w
    fills: FillMarker[];          // buys, both accounts
    avgCost: number | null;       // dollars per share, held now
    heldQty: number;
    distributionsNetCents: number; // received after withholding, from the ledger
    dividends: DividendMarker[];
    splits: SplitMarker[];
    events: EventMarker[];        // confirmed only
    earnings: string[];           // stocks only
    band: Band | null;
    withholdingCheck: { actual: number; payments: number } | null;
    source: 'tiingo';
    lastDate: string;
    fetchedAt: string;
    stale: boolean;
};

/** R29: what the watch view gets. Nothing from the plan or the ledger (buys, cost, holdings, the normal range) reaches
 *  the browser on that view. */
export type WatchData = Pick<ChartData, 'symbol' | 'isFund' | 'points' | 'withholding' | 'keptCount' | 'dividends' | 'splits' | 'events' | 'earnings' | 'source' | 'lastDate' | 'fetchedAt' | 'stale'> & { firstBuy?: string | null };

export const toWatchData = (d: ChartData): WatchData => ({
    symbol: d.symbol, isFund: d.isFund, points: d.points, withholding: d.withholding, keptCount: d.keptCount, dividends: d.dividends, splits: d.splits,
    events: d.events, earnings: d.earnings, source: d.source, lastDate: d.lastDate, fetchedAt: d.fetchedAt, stale: d.stale,
});

/** The user's withholding rate (Profile), default 30%. */
export async function readWithholding(userId: string): Promise<number> {
    const db = await connectToDatabase();
    const pref = await userPrefModel(db).findOne({ userId }, { withholdingRate: 1 }).lean();
    return validWithholding(pref?.withholdingRate) ?? DEFAULT_WITHHOLDING;
}

const toSeries = (b: { date: string; open: number; high: number; low: number; close: number; divCash: number; splitFactor: number; volume?: number | null }): SeriesBar =>
    ({ date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, divCash: b.divCash || 0, splitFactor: b.splitFactor || 1, volume: typeof b.volume === 'number' ? b.volume : null });

// σ for a symbol with under a year of history: k × the reference's last-year σ (R5's volatility ratio)
async function estimator(symbol: string) {
    if (symbol === REFERENCE_SYMBOL) return undefined;
    const ref = await getDailyBarsResult(REFERENCE_SYMBOL).catch(() => null);
    if (!ref || ref.bars.length <= BAND_LOOKBACK) return undefined;
    const refAdj = splitAdjusted(ref.bars.map(toSeries));
    const closes = refAdj.slice(-(BAND_LOOKBACK + 1)).map((b) => b.close);
    const rets: number[] = [];
    for (let i = 1; i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
    const sigmaRef = stdev(rets);
    return (adjusted: SeriesBar[]) => {
        const k = volatilityRatio(adjusted.map((b) => ({ date: b.date, close: b.close, low: b.low || b.close })), refAdj.map((b) => ({ date: b.date, close: b.close, low: b.low || b.close })));
        return k === null ? null : k * sigmaRef;
    };
}

// Rounded for the page payload: ten years of daily points go to the browser per symbol (four on /market), and
// float noise in the total-return lines (e.g. 523.1234567891234) was most of their size. Cents to 1/10,000 of a
// dollar is far below anything a chart or a percentage shows. Volume (R71) in whole shares, and only where stored.
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
const compact = (points: ChartPoint[]): ChartPoint[] =>
    points.map((p) => ({
        date: p.date, open: r4(p.open), high: r4(p.high), low: r4(p.low), price: r4(p.price), trPre: r4(p.trPre), trPost: r4(p.trPost),
        ...(typeof p.volume === 'number' ? { volume: Math.round(p.volume) } : {}),
    }));

// What both views share: the bars and the market facts of the symbol, plus the user's withholding rate, confirmed
// events and (R47) the symbol's distributions and withholding in the ledger, so the after-tax line uses what was
// actually kept. Nothing else from the ledger is read here.
async function readMarketPart(userId: string, symbol: string) {
    // A person is looking at the symbol (stock page, /market compare): on Power that stores it from now on (R54)
    const result = await getDailyBarsResult(symbol, undefined, { viewedBy: userId });
    if (!result || !result.bars.length) return null;
    // The stored path already excludes unfinished daily rows. A non-stored ticker can
    // also carry a same-day row: it must not be labelled as a confirmed close.
    const daily = !result.stored && result.freshness.expected
        ? result.bars.filter(b => b.date <= result.freshness.expected) : result.bars;
    if (!daily.length) return null;
    const bars = daily.map(toSeries);
    const today = nowInNewYork().date;
    const db = await connectToDatabase();
    const [withholding, events, fund, flows] = await Promise.all([
        readWithholding(userId),
        calendarEventModel(db).find({ userId, symbol }, { _id: 0, date: 1, type: 1, quote: 1, url: 1 }).sort({ date: 1 }).lean(),
        isFund(symbol).catch(() => false),
        cashFlowModel(db).find({ userId, ...await visibleEntries(userId), symbol, $or: [{ amountCents: { $lte: 0 } }, { postedDate: { $lte: today } }, { postedDate: { $exists: false } }], account: { $in: (await getPortfolios(userId)).map(p => p.id) }, effectiveDate: { $lte: today } }, { postedDate: 1, effectiveDate: 1, amountCents: 1, action: 1, type: 1 }).lean(),
    ]);
    const distributions: DistributionFlow[] = flows.flatMap((c): DistributionFlow[] =>
        c.type === 'distribution' ? [{ date: distributionDay(c), amountCents: c.amountCents, kind: 'distribution' }]
            : isWithholding(c.action ?? '') ? [{ date: distributionDay(c), amountCents: c.amountCents, kind: 'withholding' }] : []);
    const kept = keepByExDate(keptPayments(distributions), bars);
    const first = bars[0].date;
    const earnings = fund ? [] : await getEarningsDates(symbol, first < addDays(today, -365 * 5) ? addDays(today, -365 * 5) : first, addDays(today, 120));
    const last = daily[daily.length - 1];
    const watch: WatchData = {
        symbol,
        isFund: fund,
        points: compact(buildSeries(bars, withholding, kept.keep)),
        withholding,
        keptCount: kept.matched ? Object.keys(kept.keep).length : 0,
        dividends: dividendMarkers(bars).map((d) => (d.date in kept.keep ? { ...d, keep: kept.keep[d.date] } : d)),
        splits: splitMarkers(bars),
        events: events.map((e) => ({ date: e.date, type: e.type, quote: e.quote, url: e.url })),
        earnings,
        source: 'tiingo',
        lastDate: last.date,
        fetchedAt: last.fetchedAt,
        stale: result.freshness.stale,
    };
    return { bars, today, db, watch, flows, distributions };
}

/** R29/R30: the watch view's data. Reads nothing from the ledger and works out no normal range, so a page with four
 *  compared symbols (/market) costs four bar reads, not four ledger valuations. */
// Overview supplies an existing snapshot and the Profile rate. No view registration,
// provider refresh, earnings or per-account order details on this path.
type Snapshot = { bars: import('@/lib/market/daily-bars').DailyBar[]; withholding: number; keep?: Record<string, number> };
export function readWatchData(userId: string, symbol: string, snapshot: Snapshot): Promise<ChartPoint[]>;
export function readWatchData(userId: string, symbol: string): Promise<WatchData | null>;
export async function readWatchData(userId: string, symbol: string, snapshot?: Snapshot): Promise<ChartPoint[] | WatchData | null> {
    if (snapshot) return buildSeries(snapshot.bars.map(toSeries), snapshot.withholding, snapshot.keep);
    return (await readMarketPart(userId, symbol))?.watch ?? null;
}

export async function readChartData(userId: string, symbol: string): Promise<ChartData | null> {
    const part = await readMarketPart(userId, symbol);
    if (!part) return null;
    const { bars, today, db, watch, flows, distributions } = part;
    // R60: each buy is labelled with its Portfolio's name
    const [fills, estimate, names] = await Promise.all([
        fillModel(db).find({ userId, ...await visibleEntries(userId), symbol, account: { $in: (await getPortfolios(userId)).map(p => p.id) }, effectiveDate: { $lte: today } }, { account: 1, postedDate: 1, effectiveDate: 1, qty: 1, price: 1, amountCents: 1, action: 1 }).lean(),
        bars.length > BAND_LOOKBACK ? Promise.resolve(undefined) : estimator(symbol),
        portfolioNames(userId),
    ]);

    const entries: ValueEntry[] = [
        ...fills.map((f) => ({ kind: 'fill' as const, postedDate: f.postedDate, effectiveDate: f.effectiveDate, amountCents: f.amountCents, action: f.action ?? '', symbol, qty: f.qty })),
        ...flows.map((c) => ({ kind: 'cash_flow' as const, postedDate: c.postedDate, effectiveDate: c.effectiveDate, amountCents: c.amountCents, action: c.action ?? '', symbol, type: c.type })),
    ];
    const position = valueLedger(entries, {}).positions.find((p) => p.symbol === symbol);

    return {
        ...watch,
        fills: fills.filter((f) => f.qty > 0).map((f) => ({ date: f.effectiveDate, qty: f.qty, price: f.price, account: names[(f as { account?: string }).account ?? ''] ?? (f as { account?: string }).account ?? '' })).sort((a, b) => a.date.localeCompare(b.date)),
        avgCost: position && position.qty > 0 ? position.costCents / 100 / position.qty : null,
        heldQty: position?.qty ?? 0,
        distributionsNetCents: position?.distributionsNetCents ?? 0,
        band: volatilityBand(bars, { estimate }),
        withholdingCheck: withholdingCheck(distributions, watch.withholding, today),
    };
}
