'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useLocale, useTimeZone, useTranslations } from "next-intl";
import { isRealtime } from "@/lib/market-data";
import { isTradingDay, nowInNewYork } from "@/lib/nyse-calendar";
import { isRegularHours } from "@/lib/order-live";
import InfoTip, { TipText } from "@/components/ui/info-tip";
import { timeZoneLabel, whenFormat } from '@/lib/display-time';

// R64: say where the price on screen actually comes from, not one fixed sentence for every case.
// - 'stream': the Tiingo IEX stream is connected and US regular hours are on → "Live · Tiingo IEX";
// - 'finnhub': regular hours, no stream, a Finnhub quote → "As of {time} · Finnhub, cached up to 1 hour";
// - 'close': outside regular hours → "{date} close".
// The realtime deployment mode (NEXT_PUBLIC_OPENSTOCK_DATA_MODE=realtime, 15-second polling) keeps its own label.
export type FreshnessSource = 'stream' | 'finnhub' | 'close';
export type FreshnessInput = { source: FreshnessSource; quoteTime?: number; marketOpen: boolean };

export function pickSource({ streaming, marketOpen }: { streaming: boolean; marketOpen: boolean }): FreshnessSource {
    if (!marketOpen) return 'close';
    return streaming ? 'stream' : 'finnhub';
}

export function marketOpenNow(now = new Date()): boolean {
    const ny = nowInNewYork(now);
    return isRegularHours(ny.minutes, isTradingDay(ny.date), ny.date);
}

type Labels = {
    live: string; stream: string; finnhub: (time: string) => string; finnhubNoTime: string;
    close: (date: string) => string; closeNoDate: string; info: string[]; infoLabel: string;
};

/** The label text, pure so tests can check every case. Times are formatted by the caller's `fmt`. */
export function freshnessText(input: FreshnessInput, labels: Labels, fmt: { time: (t: number) => string; date: (t: number) => string }): string {
    if (isRealtime) return labels.live;
    const t = input.quoteTime && input.quoteTime > 0 ? input.quoteTime : undefined;
    if (input.source === 'stream') return labels.stream;
    if (input.source === 'finnhub') return t ? labels.finnhub(fmt.time(t)) : labels.finnhubNoTime;
    return t ? labels.close(fmt.date(t)) : labels.closeNoDate;
}

function useLabels(): Labels {
    const t = useTranslations('DataFreshness');
    const zone = timeZoneLabel(useLocale(), useTimeZone() ?? 'UTC');
    return {
        live: t('live'),
        stream: t('stream'),
        finnhub: (time) => t('finnhub', { time, zone }),
        finnhubNoTime: t('finnhubNoTime'),
        close: (date) => t('close', { date }),
        closeNoDate: t('closeNoDate'),
        info: [t('infoStream'), t('infoFinnhub'), t('infoLists')],
        infoLabel: t('infoLabel'),
    };
}

// The label in the viewer's language. Whether the market is open and the times are worked out after mount, in the
// viewer's own time zone, so server and browser never disagree.
export const LocalizedDataFreshness = ({ streaming = false, quoteTime }: { streaming?: boolean; quoteTime?: number }) => {
    const labels = useLabels();
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const [open, setOpen] = useState<boolean | null>(null);
    useEffect(() => {
        const tick = () => setOpen(marketOpenNow());
        tick();
        const id = setInterval(tick, 60_000);
        return () => clearInterval(id);
    }, []);
    if (open === null) return <span className="text-[12px] text-faint" data-testid="data-freshness" />;
    const source = pickSource({ streaming, marketOpen: open });
    const text = freshnessText({ source, quoteTime, marketOpen: open }, labels, {
        time: (s) => new Date(s * 1000).toLocaleString(locale, whenFormat(timeZone)),
        date: (s) => new Date(s * 1000).toLocaleDateString(locale, { timeZone: 'America/New_York', month: 'short', day: 'numeric' }),
    });
    return (
        <span className="inline-flex items-center gap-1.5 text-[12px] text-faint" data-testid="data-freshness" data-source={isRealtime ? 'realtime' : source}>
            {(isRealtime || source === 'stream') && <span className="live-dot" />}
            {text}
            <InfoTip label={labels.infoLabel} guide="data-freshness">
                {labels.info.map((line) => <TipText key={line}>{line}</TipText>)}
            </InfoTip>
        </span>
    );
};

// A page whose label sits away from the table that holds the prices (the watchlist header): the table reports what it
// has, the label reads it.
type Report = { streaming: boolean; quoteTime?: number };
const FreshnessContext = createContext<{ report: Report; set: (r: Report) => void } | null>(null);

export function FreshnessProvider({ children }: { children: ReactNode }) {
    const [report, set] = useState<Report>({ streaming: false });
    return <FreshnessContext.Provider value={{ report, set }}>{children}</FreshnessContext.Provider>;
}

/** Called by a table with its live state: whether the stream is up, and the newest quote time among its rows. */
export function useReportFreshness(streaming: boolean, quoteTime?: number) {
    const ctx = useContext(FreshnessContext);
    const set = ctx?.set;
    useEffect(() => { set?.({ streaming, quoteTime }); }, [set, streaming, quoteTime]);
}

export const ReportedDataFreshness = () => {
    const ctx = useContext(FreshnessContext);
    return <LocalizedDataFreshness streaming={ctx?.report.streaming} quoteTime={ctx?.report.quoteTime} />;
};

export default LocalizedDataFreshness;
