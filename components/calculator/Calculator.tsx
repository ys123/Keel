'use client';

import InfoTip, { TipText } from '@/components/ui/info-tip';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import { fetchAllocation, fetchBaseRates, fetchExposure, fetchOrderQuote, fetchReference } from '@/lib/actions/calculator.actions';
import type { AllocationView } from '@/lib/market/allocation';
import { getRegretPrompt, recordRegret, type RegretPrompt } from '@/lib/actions/behavior.actions';
import { getPolicyState, type PolicyState } from '@/lib/actions/policy.actions';
import { getFundingState } from '@/lib/actions/funding.actions';
import { useLiveQuotes } from '@/hooks/useLiveQuotes';
import { compareLive, FINNHUB_POLL_MS, isRegularHours, shouldPollFinnhub, STREAM_SILENCE_MS, type LiveSource } from '@/lib/order-live';
import type { Reference } from '@/lib/market/reference';
import type { BaseRates } from '@/lib/base-rates';
import type { ExposureView } from '@/lib/market/exposure';
import { capOf, ladderFor, monthlyPlan, orderFor, orderLine, DEFAULT_MARKUP, MARKUP_WINDOW, MARKUP_WINDOW_BEFORE, MARKUP_WINDOW_SINCE, type Order, type OrderFail, type LegInfo } from '@/lib/order-calc';
import { currentCycle, dayOfWeek, fundingDayFor, holidayOn, isTradingDay, nowInNewYork, ymd, type Cycle, type FundingSchedule } from '@/lib/nyse-calendar';
import { cardGate, type CardGate } from '@/lib/order-guard';
import { cn } from '@/lib/utils';
import { getOrderGuide, getOrderSettings, markOrderPlaced, saveOrderSettings, type OrderGuide } from '@/lib/actions/order-settings.actions';
import { DEFAULT_ORDER_SETTINGS, hasUserInput, marketOpenAt, sanitizeOrderSettings, SYMBOL_RE, type OrderSettings } from '@/lib/order-settings';
import { DEFAULT_POLICY, basketOf, defaultSymbol, underweightHint } from '@/lib/policy';
import { buyInfoFor } from '@/lib/calendar/month';
import { getBoundaryChoices, setBoundaryChoice } from '@/lib/actions/boundary.actions';
import { boundaryLocked, boundaryOf, orderCycle, withMerges, type BoundaryChoice as Choice, type BoundaryChoices } from '@/lib/boundary';
import OrderNotes, { type NoteLine } from '@/components/calculator/OrderNotes';
import CopyField from '@/components/calculator/CopyField';
import { publishCardLimits } from '@/lib/chart/card-limits';
import BoundaryChoice from '@/components/calculator/BoundaryChoice';
import MonthCalendar from '@/components/calendar/MonthCalendar';

// The weekly order card (requirements §3.6, §9 "下单卡的界面要求"). The first screen is this week's order with
// Symbol / Quantity / Limit as copy buttons; the only number typed in is this month's amount. Everything else is
// worked out (buy dates, markup) or fetched (the At Close price). Inputs are kept on the server per user (R12), so
// every browser shows the same order; this browser keeps a copy for offline use and the first load migrates it.

type Settings = OrderSettings;
const KEY = 'openstock.calculator.v1';
const DEFAULTS: Settings = DEFAULT_ORDER_SETTINGS;
const SYM = SYMBOL_RE;
const usd = (c: number) => `${c < 0 ? '-' : ''}$${(Math.abs(c) / 100).toFixed(2)}`;
const cents = (v: string | undefined) => (v && Number(v) > 0 ? Math.round(Number(v) * 100) : 0);
const SAVE_DELAY_MS = 800;

function loadLocal(): Settings {
    try {
        return sanitizeOrderSettings(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
    } catch {
        return DEFAULTS;
    }
}

// The live price for the symbol on the card (T2): Tiingo's stream, else Finnhub's /quote once a minute when the stream
// has been silent for two minutes in regular hours. Only a hint: it never changes the limit or the quantity.
function useOrderLivePrice(symbol: string): { price: number; source: LiveSource } | null {
    const live = useLiveQuotes(symbol ? [symbol] : []);
    const streamed = live[symbol];
    const lastStreamAt = useRef<number | null>(null);
    const [finnhub, setFinnhub] = useState<{ symbol: string; price: number; at: number } | null>(null);
    const [, rerender] = useState(0);

    useEffect(() => {
        if (streamed?.src === 'tiingo' && streamed.c) lastStreamAt.current = Date.now();
    }, [streamed?.c, streamed?.t, streamed?.src]);

    useEffect(() => {
        lastStreamAt.current = null;
        const mountedAt = Date.now();
        let lastPoll = 0;
        let cancelled = false;
        const tick = async () => {
            const ny = nowInNewYork();
            const now = Date.now();
            rerender((n) => n + 1); // re-check whether the streamed price is still fresh
            if (!shouldPollFinnhub({ now, mountedAt, lastStreamAt: lastStreamAt.current, marketOpen: isRegularHours(ny.minutes, isTradingDay(ny.date)) })) return;
            if (now - lastPoll < FINNHUB_POLL_MS) return;
            lastPoll = now;
            const q = await fetchOrderQuote(symbol).catch(() => null);
            if (q && !cancelled) setFinnhub({ symbol, price: q.c, at: now });
        };
        const timer = setInterval(tick, 15_000);
        return () => { cancelled = true; clearInterval(timer); };
    }, [symbol]);

    const streamFresh = lastStreamAt.current !== null && Date.now() - lastStreamAt.current <= STREAM_SILENCE_MS;
    if (streamed?.src === 'tiingo' && streamed.c && streamFresh) return { price: streamed.c, source: 'tiingo' };
    if (finnhub && finnhub.symbol === symbol && Date.now() - finnhub.at <= 3 * FINNHUB_POLL_MS) return { price: finnhub.price, source: 'finnhub' };
    if (streamed?.src === 'tiingo' && streamed.c) return { price: streamed.c, source: 'tiingo' };
    return null;
}

export default function Calculator({ compact = false }: { compact?: boolean }) {
    const t = useTranslations('Calculator');
    const locale = useLocale();
    const [st, setSt] = useState<Settings>(DEFAULTS);
    const [ready, setReady] = useState(false);
    const [ref, setRef] = useState<Record<string, Reference | null | 'loading'>>({});
    const [symInput, setSymInput] = useState('');
    const [closedInput, setClosedInput] = useState('');
    const [today, setToday] = useState<string | null>(null);

    // The browser copy first (instant, offline), then the server's. With nothing on the server yet, the browser copy
    // is migrated up once. Every change is kept locally at once and saved to the server shortly after.
    const [synced, setSynced] = useState(false);
    useEffect(() => {
        const local = loadLocal();
        setSt(local);
        setToday(nowInNewYork().date);
        setReady(true);
        getOrderSettings().then((server) => {
            if (server) setSt(server);
            else if (hasUserInput(local)) saveOrderSettings(local).catch(() => {});
        }).catch(() => {}).finally(() => setSynced(true));
    }, []);
    useEffect(() => { if (ready) try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* storage off */ } }, [st, ready]);
    const dirty = useRef(false);
    useEffect(() => {
        if (!synced || !dirty.current) return;
        const timer = setTimeout(() => { dirty.current = false; saveOrderSettings(st).catch(() => toast.error(t('saveFailed'))); }, SAVE_DELAY_MS);
        return () => clearTimeout(timer);
    }, [st, synced, t]);
    const update = (patch: Partial<Settings>) => { dirty.current = true; setSt((s) => ({ ...s, ...patch })); };

    // The investment policy in force (T11) decides the order type and share mode, and the ETF basket (R7). A change
    // saved in Profile waits out its cooling-off period; until then the old version keeps applying here.
    const [policy, setPolicy] = useState<PolicyState | null | undefined>(undefined);
    useEffect(() => { if (synced) getPolicyState().then(setPolicy).catch(() => setPolicy(null)); }, [synced]);
    const ruled = policy?.current ?? null;
    const inForce = ruled?.settings ?? DEFAULT_POLICY;
    const basket = useMemo(() => basketOf(inForce), [inForce]);
    // Target weights of the policy in force (R1): with several ETFs, the most underweight one
    const [allocation, setAllocation] = useState<AllocationView | null | undefined>(undefined);
    useEffect(() => { if (ready) fetchAllocation().then(setAllocation).catch(() => setAllocation(null)); }, [ready]);
    const under = underweightHint(inForce, allocation?.rows ?? []);
    // The symbol the card opens on, once both have loaded: with several ETFs and something held, the most
    // underweight; otherwise the policy's symbol. A symbol picked by hand before then is kept.
    const picked = useRef(false);
    const defaulted = useRef(false);
    useEffect(() => {
        if (defaulted.current || policy === undefined || allocation === undefined) return;
        defaulted.current = true;
        if (picked.current) return;
        setSt((s) => ({ ...s, sym: defaultSymbol(inForce, allocation?.rows ?? []) }));
    }, [policy, allocation, inForce]);
    const planType = ruled?.settings.orderType ?? st.plan;
    const shareMode = ruled?.settings.shares ?? st.mode;
    const closed = useMemo(() => new Set(st.closed), [st.closed]);
    // The funding day (R9) from Profile, the same schedule the server uses; no dates until it has loaded
    const [funding, setFunding] = useState<FundingSchedule | null>(null);
    useEffect(() => { if (ready) getFundingState().then((f) => setFunding(f.schedule)).catch(() => setFunding([])); }, [ready]);
    // Boundary-week choices (R17): a merged week moves the card on to d1, with both amounts
    const [choices, setChoices] = useState<BoundaryChoices>({});
    useEffect(() => { if (synced) getBoundaryChoices().then(setChoices).catch(() => {}); }, [synced]);
    const cyc: Cycle | null = useMemo(() => (today && funding ? orderCycle(today, closed, funding, choices) : null), [today, closed, funding, choices]);
    // The boundary week the card's next buy is part of, before any merge (the choice line shows in that week only)
    const boundary = useMemo(() => {
        const base = today && funding ? currentCycle(today, closed, funding) : null;
        return base ? boundaryOf(base.next, closed, funding!) : null;
    }, [today, closed, funding]);
    const sym = st.sym;

    // The three steps on /plan and the amount suggestion (R12), from the server: ledger deposits and fills, and the
    // "order placed" mark. Read again when the card's symbol or this cycle's amount changes.
    const [guide, setGuide] = useState<OrderGuide | null>(null);
    const cycleAmount = cyc ? st.month[cyc.key] ?? '' : '';
    const loadGuide = useCallback(() => { getOrderGuide(sym).then(setGuide).catch(() => {}); }, [sym]);
    useEffect(() => { if (synced) loadGuide(); }, [synced, loadGuide, cycleAmount]);
    const placeOrder = async () => {
        if (!guide?.buyDate) return;
        const res = await markOrderPlaced(guide.buyDate, sym).catch(() => ({ ok: false }));
        if (res.ok) { toast.success(t('stepPlacedSaved')); loadGuide(); } else toast.error(t('saveFailed'));
    };

    const load1 = useCallback(async (s: string) => {
        setRef((r) => ({ ...r, [s]: r[s] && r[s] !== 'loading' ? r[s] : 'loading' }));
        const res = await fetchReference(s).catch(() => null);
        setRef((r) => ({ ...r, [s]: res }));
    }, []);
    useEffect(() => { if (ready) load1(sym); }, [ready, sym, load1]);
    useEffect(() => {
        const again = () => { if (document.visibilityState === 'visible') { setToday(nowInNewYork().date); load1(sym); } };
        document.addEventListener('visibilitychange', again);
        const timer = setInterval(again, 30 * 60 * 1000);
        return () => { document.removeEventListener('visibilitychange', again); clearInterval(timer); };
    }, [sym, load1]);

    const [rates, setRates] = useState<Record<string, BaseRates | null>>({});
    useEffect(() => {
        if (!ready || sym in rates) return;
        let cancelled = false;
        fetchBaseRates(sym).catch(() => null).then((r) => { if (!cancelled) setRates((m) => ({ ...m, [sym]: r })); });
        return () => { cancelled = true; };
    }, [ready, sym, rates]);
    const rate = rates[sym];
    const [exposures, setExposures] = useState<Record<string, ExposureView | null>>({});
    const isBasket = basket.includes(sym);
    useEffect(() => {
        if (!ready || isBasket || sym in exposures) return;
        let cancelled = false;
        fetchExposure(sym).catch(() => null).then((x) => { if (!cancelled) setExposures((m) => ({ ...m, [sym]: x })); });
        return () => { cancelled = true; };
    }, [ready, sym, isBasket, exposures]);
    const exposure = isBasket ? null : exposures[sym];

    // After a buy shows up in the ledger, one optional question: how it felt (T10). Asked once per fill.
    const [regret, setRegret] = useState<RegretPrompt | null>(null);
    useEffect(() => { if (ready && !compact) getRegretPrompt().then(setRegret).catch(() => {}); }, [ready, compact]);
    const answerRegret = async (score: number | null) => {
        if (!regret) return;
        const fill = regret;
        setRegret(null);
        await recordRegret(fill.id, score).catch(() => toast.error(t('regretFailed')));
        if (score !== null) toast.success(t('regretSaved'));
    };

    const live = useOrderLivePrice(sym);
    const r = ref[sym];
    const fetched = r && r !== 'loading' ? r : null;
    const manual = st.manual[sym];
    // Bars more than one session old: no limit and no quantity, unless the close was typed in by hand (A3)
    const stale = !manual && !!fetched?.freshness.stale;
    const P = manual ? cents(manual) : stale ? 0 : fetched?.closeCents ?? 0;
    const mk = fetched?.markup ?? DEFAULT_MARKUP;
    const cap = P > 0 ? capOf(P, mk) : 0;

    const basePlanFor = useCallback((key: string, dates: string[]) => monthlyPlan(cents(st.month[key]), dates, cap), [st.month, cap]);
    const planFor = useMemo(() => withMerges(basePlanFor, closed, funding ?? [], choices), [basePlanFor, closed, funding, choices]);
    const plan = cyc ? planFor(cyc.key, cyc.dates) : {};
    const next = cyc?.next ?? null;
    const me = next ? plan[next] : undefined;
    const M = cyc ? cents(st.month[cyc.key]) : 0;
    const over = next && st.over[next] ? cents(st.over[next]) : null;
    const C = over ?? me?.amount ?? 0;
    const k = Object.keys(plan).length;
    const isLast = !!me && me.index === me.count;

    const fmt = (s: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }) => {
        const [y, m, d] = s.split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale, { ...opts, timeZone: 'UTC' });
    };

    type Shown = (Order | OrderFail) & Partial<LegInfo>;
    let orders: Shown[] = [];
    let fallback = false;
    if (C > 0 && P > 0 && (me || over != null)) {
        if (planType === 'ladder') { const l = ladderFor(C, P, shareMode, mk); orders = l.legs; fallback = l.fallback; }
        else orders = [orderFor(C, P, shareMode, mk)];
    }
    const isLadder = planType === 'ladder' && !fallback;
    const okOrders = orders.filter((o): o is Order & Partial<LegInfo> => o.ok);
    const reserved = okOrders.reduce((s, o) => s + o.reserved, 0);
    const lines = okOrders.map((o) => orderLine(sym, o, isLadder && o.leg !== 1 ? 'GTC' : 'Day'));
    // R39: the card's two guards (ledger more than 35 days old; more frozen than the ledger's Schwab cash)
    const gate: CardGate = guide ? cardGate({ importState: guide.importState, reservedCents: reserved, cashCents: guide.cashCents }) : null;
    const nextBuy = cyc?.dates.find((d) => d > (next ?? '') && plan[d]);
    // Against the highest limit on the card (leg 1 of a ladder): would the order fill at today's price?
    const topLimit = okOrders.reduce((m, o) => Math.max(m, o.L), 0);
    const liveCmp = live && topLimit ? compareLive(Math.round(live.price * 100), topLimit) : null;
    // R28: the decision chart on the stock page draws these limits as they are; it never works them out itself
    const limitsKey = next && today && okOrders.length && !gate ? `${sym}|${next}|${today}|${okOrders.map((o) => o.L).join(',')}` : '';
    useEffect(() => {
        if (!ready || !limitsKey) return;
        const [symbol, buyDate, computedOn, list] = limitsKey.split('|');
        publishCardLimits({ symbol, buyDate, computedOn, limits: list.split(',').map(Number) });
    }, [ready, limitsKey]);

    const pick = (raw: string) => {
        const s = raw.trim().toUpperCase();
        if (!SYM.test(s)) return toast.error(t('badSymbol'));
        picked.current = true;
        update({ sym: s, recent: basket.includes(s) || st.recent.includes(s) ? st.recent : [s, ...st.recent].slice(0, 4) });
        setSymInput('');
    };

    // ---- calendar (R8: the shared month calendar; the same functions as the order above) ----
    const buyInfo = (s: string) => buyInfoFor(s, closed, funding ?? undefined, planFor, (d) => (st.over[d] ? cents(st.over[d]) : null));
    const noteFor = (s: string) => {
        const b = buyInfo(s);
        const h = holidayOn(s);
        if (b?.skip && b.into) return t('calMerged', { date: fmt(s), d1: fmt(b.into) });
        if (b?.skip) return t('calSkip', { date: fmt(s), k: b.k });
        if (b) return t('calBuy', { date: fmt(s), month: fmt(ymd(2026, b.month, 1), { month: 'long' }), index: b.index, count: b.count, amount: b.amount ? usd(b.amount) : '—' }) + (b.from ? ' ' + t('calMergedFrom', { last: fmt(b.from) }) : '');
        if (h) return t('calHoliday', { date: fmt(s), name: t(`holidays.${h}`) });
        if (closed.has(s)) return t('calClosed', { date: fmt(s) });
        const w = dayOfWeek(s);
        return w === 0 || w === 6 ? t('calWeekend', { date: fmt(s) }) : t('calTrading', { date: fmt(s) });
    };

    const calendar = today && funding ? (
        <MonthCalendar today={today} next={next} closed={closed} buyInfo={buyInfo} noteFor={noteFor} fmt={fmt}
            hint={next ? t('calNext', { date: fmt(next), amount: me ? usd(me.amount) : '—' }) : undefined} />
    ) : null;

    const [choosing, setChoosing] = useState(false);
    const choose = async (c: Choice) => {
        if (!boundary) return;
        setChoosing(true);
        const res = await setBoundaryChoice(boundary.last, c).catch(() => null);
        setChoosing(false);
        if (!res?.ok) return void toast.error(res && !res.ok && res.error === 'locked' ? t('boundaryLocked') : t('saveFailed'));
        setChoices((m) => ({ ...m, [boundary.last]: c }));
        loadGuide();
    };
    const boundaryRow = boundary && funding ? (() => {
        const lastAmount = basePlanFor(boundary.lastCycle.key, boundary.lastCycle.dates)[boundary.last]?.amount ?? 0;
        const d1Amount = basePlanFor(boundary.d1Cycle.key, boundary.d1Cycle.dates)[boundary.d1]?.amount ?? 0;
        const sg = marketOpenAt(boundary.last);
        return (
            <BoundaryChoice last={fmt(boundary.last)} d1={fmt(boundary.d1)}
                lastLabel={t('boundaryLast', { month: fmt(ymd(boundary.lastCycle.year, boundary.lastCycle.month, 1), { month: 'long' }), amount: lastAmount ? usd(lastAmount) : '—' })}
                d1Label={t('boundaryFirst', { month: fmt(ymd(boundary.d1Cycle.year, boundary.d1Cycle.month, 1), { month: 'long' }), amount: d1Amount ? usd(d1Amount) : '—' })}
                choice={choices[boundary.last] ?? 'split'} locked={boundaryLocked(boundary.last, new Date())}
                lockAt={`${fmt(sg.date)} ${sg.time}`} busy={choosing} onChoose={choose} />
        );
    })() : null;

    if (!ready) return <div className="card h-64 animate-pulse" aria-busy="true" />;

    // One order as the card shows it. `copy` false (R39, cash short): the numbers stay readable, with no copy buttons.
    const orderBox = (o: Shown, i: number, opts: { ladder: boolean; gate: CardGate; amountC: number }) => {
        const copy = !opts.gate;
        if (!o.ok) return <div key={i} className="card p-4 text-[14px] text-down">{t('underOne', { symbol: sym, amount: usd(opts.amountC) })}</div>;
        const tif = opts.ladder && o.leg !== 1 ? 'GTC' : 'Day';
        const qty = o.mode === 'amt' ? (o.amount / 100).toFixed(2) : o.mode === 'frac' ? (o.qh / 100).toFixed(2) : String(o.n);
        const pct = ((o.L / P - 1) * 100).toFixed(2);
        const field = (label: string, value: string, big = false) => copy
            ? <CopyField label={label} value={value} big={big} />
            : <div className="flex flex-col gap-0.5 rounded-md border border-down/40 px-2.5 py-1.5"><span className="text-[11px] text-faint">{label}</span><span className={cn('num', big ? 'text-[18px]' : 'text-[15px]')}>{value}</span></div>;
        return (
            <div key={i} className={cn('card flex flex-col gap-2.5 p-3.5', !copy && 'border-down/60')}>
                {i === 0 && cashShortLine(opts.gate)}
                <div className="flex items-center justify-between text-[13px]">
                    <b>{opts.ladder ? t('leg', { leg: o.leg ?? 1, pct: [50, 30, 20][(o.leg ?? 1) - 1] }) : copy ? t('tapToCopy') : t('noCopy')}</b>
                    <span className="num text-faint">{t('reserve', { amount: usd(o.reserved) })}</span>
                </div>
                <div className="grid grid-cols-[1fr_1fr_1.2fr] gap-2">
                    {field('Symbol', sym)}
                    {field(o.mode === 'amt' ? 'Amount $' : 'Quantity', qty)}
                    {field('Limit $', (o.L / 100).toFixed(2), true)}
                </div>
                <p className="flex flex-wrap gap-1.5 text-[12px] text-faint">
                    {['Buy', o.mode === 'amt' ? 'Dollars' : 'Shares', 'Limit', tif, t('regularHours')].map((x) => <span key={x} className="pill">{x}</span>)}
                    <span className="pill num">{Number(pct) >= 0 ? '+' : ''}{pct}%</span>
                </p>
                {o.mode === 'whole' && o.tight && <p className="text-[12px] text-faint">{t('tightened', { limit: (o.L / 100).toFixed(2), n: o.n })}</p>}
            </div>
        );
    };
    const staleImport = (
        <div className="card flex flex-col gap-1.5 p-4 text-[14px] text-down" data-guard="import_stale">
            <p>{t('importStale', { days: guide?.importState.days ?? 0 })}</p>
            <Link href="/ledger" className="self-start underline">{t('importStaleLink')}</Link>
        </div>
    );
    const cashShortLine = (g: CardGate) => g?.kind === 'cash_short'
        ? <p className="text-[13px] font-semibold text-down" data-guard="cash_short">{t('cashShort', { reserved: usd(g.reservedCents), cash: usd(g.cashCents) })}</p>
        : null;

    const steps = !compact && cyc ? [
        { key: 'amount', done: M > 0, text: M > 0 ? t('stepAmountDone', { amount: usd(M) }) : t('stepAmount') },
        { key: 'placed', done: !!guide?.placed, text: guide?.placed ? t('stepPlacedDone', { date: guide.buyDate ? fmt(guide.buyDate) : '' }) : t('stepPlaced', { date: guide?.buyDate ? fmt(guide.buyDate) : '' }) },
        { key: 'filled', done: !!guide?.filled, text: guide?.filled ? t('stepFilledDone', { symbol: sym }) : t('stepFilled', { symbol: sym }) },
    ] : [];

    // R22: every explanation under the order goes in one card, one line each, in this order; a line with nothing to
    // say is left out. The live price is a reference, not an alarm: neutral, never red.
    const notes: NoteLine[] = [
        planType === 'ladder' && fallback && orders[0]?.ok ? { key: 'ladderFallback', text: t('ladderFallback') } : null,
        isLadder && orders.length < 3 ? { key: 'ladderMerged', text: t('ladderMerged', { count: orders.length }) } : null,
        isLadder ? { key: 'ladderSweep', text: t('ladderSweep') } : null,
        guide?.importState.state === 'never' ? { key: 'importNever', text: t('importNever') } : null,
        liveCmp ? {
            key: 'live',
            text: (liveCmp.kind === 'fills'
                ? t('liveFills', { price: usd(liveCmp.priceCents), limit: usd(liveCmp.limitCents) })
                : t('liveAbove', { price: usd(liveCmp.priceCents), limit: usd(liveCmp.limitCents), pct: (liveCmp.pct * 100).toFixed(2) }))
                + ` · ${live!.source === 'tiingo' ? t('liveViaTiingo') : t('liveViaFinnhub')}`,
        } : null,
        rate && rate.touch21 !== null && rate.medianMae21 !== null ? {
            key: 'baseRates',
            text: rate.estimate
                ? t('baseRatesEstimated', { symbol: sym, reference: rate.estimate.reference, k: rate.estimate.k.toFixed(1), sessions: rate.estimate.sessions, years: Math.max(1, Math.round(rate.n / 252)), touch21: `${(rate.touch21 * 100).toFixed(0)}%`, mae21: `${(rate.medianMae21 * 100).toFixed(1)}%` })
                : t('baseRates', { symbol: sym, years: Math.max(1, Math.round(rate.n / 252)), touch21: `${(rate.touch21 * 100).toFixed(0)}%`, mae21: `${(rate.medianMae21 * 100).toFixed(1)}%` }),
        } : null,
        under ? { key: 'underweight', text: t('underweight', { symbol: under.symbol, target: (under.targetWeight * 100).toFixed(1), current: ((under.currentWeight ?? 0) * 100).toFixed(1) }) } : null,
        exposure ? {
            key: 'exposure',
            tone: exposure.overLimit ? 'down' : undefined,
            text: t('exposure', {
                ibkr: exposure.ibkrShare === null ? t('exposureNoIbkr') : `${(exposure.ibkrShare * 100).toFixed(1)}%`,
                limit: `${+(exposure.limit * 100).toFixed(2)}%`,
                look: exposure.lookThroughShare === null ? '—' : `${(exposure.lookThroughShare * 100).toFixed(2)}%`,
            }) + (exposure.missingWeights.length > 0 ? ` ${t('exposureMissing', { symbols: exposure.missingWeights.join(', ') })}` : ''),
        } : null,
    ].filter((x): x is NoteLine => x !== null);

    return (
        <div className="flex flex-col gap-3">
            {steps.length > 0 && (
                <ol className="card flex flex-col gap-1.5 p-3.5 text-[13px]" aria-label={t('stepsLabel')}>
                    {steps.map((step, i) => (
                        <li key={step.key} className={cn('flex flex-wrap items-center gap-2', step.done ? 'text-up' : '')}>
                            <span aria-hidden className="num w-5">{step.done ? '✓' : `${i + 1}.`}</span>
                            <span>{step.text}</span>
                            {step.key === 'placed' && !step.done && M > 0 && guide?.buyDate && (
                                <button type="button" className="btn btn-ghost h-7" onClick={placeOrder}>{t('stepPlacedButton')}</button>
                            )}
                            {step.key === 'filled' && !step.done && guide?.placed && (
                                <Link href="/ledger" className="underline">{t('stepFilledLink')}</Link>
                            )}
                        </li>
                    ))}
                    {/* R22: the regret question is not on the order card: once, here, after step 3 is done */}
                    {guide?.filled && regret && (
                        <li className="mt-1 flex flex-col gap-2 border-t border-line pt-2">
                            <p>{t('regretAsk', { symbol: regret.symbol, qty: regret.qty, price: regret.price.toFixed(2), date: fmt(regret.date) })}</p>
                            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('regretScale')}>
                                {[1, 2, 3, 4, 5].map((n) => (
                                    <button key={n} type="button" className="btn btn-ghost h-8 w-9 num" onClick={() => answerRegret(n)}>{n}</button>
                                ))}
                                <span className="text-[12px] text-faint">{t('regretScale')}</span>
                                <button type="button" className="btn btn-ghost ms-auto h-8" onClick={() => answerRegret(null)}>{t('regretSkip')}</button>
                            </div>
                        </li>
                    )}
                </ol>
            )}
            {/* R52: on /plan the boundary-week choice sits next to step 1, since it decides how much this week buys */}
            {!compact && boundaryRow}
            {/* 1. This week's order: first screen, no scrolling (R22: steps, the order; on Overview then the boundary choice) */}
            <section className="hatch">
                <div className="section-head">
                    <div className="min-w-0">
                        <h1 className="section-title">{t('title')}</h1>
                        <p className="section-sub">
                            {!next ? '' : me || over != null ? t('when', { date: fmt(next), index: me?.index ?? '?', count: me?.count ?? cyc!.dates.length }) : t('whenSkip', { date: fmt(next) })}
                        </p>
                        {next && (me || over != null) && (() => {
                            const sg = marketOpenAt(next);
                            return <p className="section-sub num">{t('placeBy', { date: fmt(next), time: sg.time, season: sg.summer ? 'summer' : 'winter' })}</p>;
                        })()}
                    </div>
                </div>
                <div className="flex flex-col gap-2.5" aria-live="polite">
                    {stale ? (
                        <div className="card p-4 text-[14px] text-down">{t('stale', { date: fetched?.freshness.lastDate ? fmt(fetched.freshness.lastDate) : '—' })}</div>
                    ) : M > 0 && P > 0 && !me && over == null ? (
                        <div className="card p-4 text-[14px]">{t('skipWeek', { amount: usd(M), k, date: next ? fmt(next) : '' })}{nextBuy ? ` ${t('nextBuy', { date: fmt(nextBuy), amount: usd(plan[nextBuy].amount) })}` : ''}</div>
                    ) : !(C > 0 && P > 0) ? (
                        <div className="card p-4 text-[14px] text-faint">{t('empty', { symbol: sym })}</div>
                    ) : (
                        gate?.kind === 'import_stale' ? staleImport : (
                        <>
                            {orders.map((o, i) => orderBox(o, i, { ladder: isLadder, gate, amountC: C }))}
                            {lines.length > 1 && !gate && (
                                <button type="button" className="btn btn-ghost self-start" onClick={() => navigator.clipboard.writeText(lines.join('\n')).then(() => toast.success(t('copiedAll')))}>
                                    {t('copyAll', { count: lines.length })}
                                </button>
                            )}
                        </>)
                    )}
                </div>
            </section>
            {compact && boundaryRow}
            {!stale && gate?.kind !== 'import_stale' && C > 0 && P > 0 && <OrderNotes lines={notes} label={t('notesTitle')} />}

            {compact ? (<>
                <p className="text-[13px] text-faint">
                    {M > 0 ? t('summary', { amount: usd(M), k, n: cyc?.dates.length ?? 0 }) : t('summaryEmpty')}{' '}
                    <Link href="/plan" className="underline">{t('openPlan')}</Link>
                </p>
                {calendar && <div className="card p-4">{calendar}</div>}
            </>) : <>
            {/* 2. The one input */}
            <div className="card flex flex-col gap-3 p-4 text-[13px]">
                <div className="grid grid-cols-2 gap-3">
                    <label className="flex flex-col gap-1">
                        <span className="text-faint">{t('monthlyAmount', { month: cyc ? fmt(ymd(cyc.year, cyc.month, 1), { month: 'long' }) : '' })}</span>
                        <input className="num h-10 rounded-md border border-input bg-transparent px-3 text-[16px]" type="number" inputMode="decimal" min={0} step="0.01"
                            placeholder={guide?.prefill && cyc && guide.cycleKey === cyc.key ? guide.prefill.amount : undefined}
                            value={cyc ? st.month[cyc.key] ?? '' : ''} onChange={(e) => cyc && update({ month: { ...st.month, [cyc.key]: e.target.value } })} />
                    </label>
                    <label className="flex flex-col gap-1">
                        <span className="text-faint">{t('atClose')}</span>
                        <input className="num h-10 rounded-md border border-input bg-transparent px-3 text-[16px]" type="number" inputMode="decimal" min={0} step="0.01"
                            value={manual ?? (fetched && !stale ? (fetched.closeCents / 100).toFixed(2) : '')}
                            onChange={(e) => update({ manual: { ...st.manual, [sym]: e.target.value } })} />
                    </label>
                </div>
                {cyc && !(M > 0) && guide?.prefill && guide.cycleKey === cyc.key && (
                    <p className="flex flex-wrap items-center gap-2 text-faint">
                        {guide.prefill.source === 'deposit'
                            ? t('prefillDeposit', { amount: `$${guide.prefill.amount}`, dates: (guide.prefill.dates ?? []).map((d) => fmt(d)).join(', ') })
                            : t('prefillPrevious', { amount: `$${guide.prefill.amount}` })}
                        <button type="button" className="btn btn-primary h-7" onClick={() => update({ month: { ...st.month, [cyc.key]: guide.prefill!.amount } })}>{t('prefillConfirm')}</button>
                    </p>
                )}
                {(isLast && (me?.count ?? 0) > 1) || over != null ? (
                    <label className="flex flex-col gap-1">
                        <span className="text-faint">{t('accountCash')}</span>
                        <input className="num h-10 rounded-md border border-input bg-transparent px-3 text-[16px]" type="number" inputMode="decimal" min={0} step="0.01"
                            value={next ? st.over[next] ?? '' : ''}
                            onChange={(e) => { if (!next) return; const o = { ...st.over }; if (e.target.value === '') delete o[next]; else o[next] = e.target.value; update({ over: o }); }} />
                    </label>
                ) : null}
                <p className="flex flex-wrap items-center gap-2 text-faint" aria-live="polite">
                    {manual ? t('sourceManual', { symbol: sym }) : r === 'loading' ? t('sourceLoading', { symbol: sym }) : fetched
                        ? t('source', { symbol: sym, date: fmt(fetched.date, { month: 'numeric', day: 'numeric' }), markup: (fetched.markup * 100).toFixed(1), gaps: fetched.gaps, source: 'Tiingo' })
                        : t('sourceFailed', { symbol: sym })}
                    {fetched && !manual && r !== 'loading' ? (
                        <InfoTip label={t('markupInfoLabel')} guide="markup-window">
                            <TipText>{t('markupInfo', { window: fetched.window ?? MARKUP_WINDOW, gaps: fetched.gaps, since: MARKUP_WINDOW_SINCE, before: MARKUP_WINDOW_BEFORE })}</TipText>
                        </InfoTip>
                    ) : null}
                    <button type="button" className="btn btn-ghost h-7" onClick={() => { const m = { ...st.manual }; delete m[sym]; update({ manual: m }); load1(sym); }}>
                        <RefreshCw className="size-3.5" /> {t('refresh')}
                    </button>
                </p>
                <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={t('whichEtf')}>
                    {[...basket, ...st.recent.filter((s) => !basket.includes(s))].map((s) => (
                        <button key={s} type="button" role="radio" aria-checked={s === sym} className={cn('btn btn-ghost mono h-8', s === sym && 'is-on')} onClick={() => { picked.current = true; update({ sym: s }); }}>{s}</button>
                    ))}
                    <input className="mono h-8 w-24 rounded-md border border-input bg-transparent px-2 uppercase" placeholder={t('symbolPlaceholder')} maxLength={10} value={symInput}
                        onChange={(e) => setSymInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); pick(symInput); } }} aria-label={t('anySymbol')} />
                </div>
                <p>
                    {M > 0
                        ? t('summary', { amount: usd(M), k, n: cyc?.dates.length ?? 0 }) + (me ? ' ' + t('thisBuy', { index: me.index, amount: usd(C) }) : '') + (reserved && C - reserved > 0 ? ' ' + (isLast ? t('leftoverLast', { amount: usd(C - reserved) }) : t('leftover', { amount: usd(C - reserved) })) : '')
                        : t('summaryEmpty')}
                </p>
            </div>

            {/* 3. Collapsed by default: calendar, settings, rules */}
            <details className="card p-4 text-[13px]">
                <summary className="cursor-pointer font-semibold">{t('calendar')}</summary>
                <div className="mt-3">
                    {calendar}
                </div>
            </details>

            <details className="card p-4 text-[13px]">
                <summary className="cursor-pointer font-semibold">{t('settings')}</summary>
                <div className="mt-3 flex flex-col gap-4">
                    {ruled && (
                        <p className="text-faint">
                            {t('policyRules', { version: ruled.version })}{' '}
                            {policy!.pending.length > 0 && t('policyPending', { version: policy!.pending[0].version, date: fmt(policy!.pending[0].effectiveAt.slice(0, 10)) }) + ' '}
                            <Link href="/profile?tab=plan#policy" className="underline">{t('policyEdit')}</Link>
                        </p>
                    )}
                    <div className="flex flex-col gap-1.5">
                        <b className="flex items-center gap-1">{t('orderType')}<InfoTip label={t('orderType')}>{t('orderTypeHelp')}</InfoTip></b>
                        <div className="flex flex-wrap gap-1.5">
                            <button type="button" className={cn('btn btn-ghost h-8', planType === 'single' && 'is-on')} disabled={!!ruled} onClick={() => update({ plan: 'single' })}>{t('single')}</button>
                            <button type="button" className={cn('btn btn-ghost h-8', planType === 'ladder' && 'is-on')} disabled={!!ruled} onClick={() => update({ plan: 'ladder' })}>{t('ladder')}</button>
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <b className="flex items-center gap-1">{t('shares')}<InfoTip label={t('shares')}>{t('sharesHelp')}</InfoTip></b>
                        <div className="flex flex-wrap gap-1.5">
                            <button type="button" className={cn('btn btn-ghost h-8', shareMode === 'whole' && 'is-on')} disabled={!!ruled} onClick={() => update({ mode: 'whole' })}>{t('whole')}</button>
                            <button type="button" className={cn('btn btn-ghost h-8', shareMode === 'frac' && 'is-on')} disabled={!!ruled} onClick={() => update({ mode: 'frac' })}>{t('frac')}</button>
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <b className="flex items-center gap-1">{t('extraClosures')}<InfoTip label={t('extraClosures')}>{t('extraClosuresHelp')}</InfoTip></b>
                        <div className="flex flex-wrap items-center gap-1.5">
                            {st.closed.map((d) => (
                                <button key={d} type="button" className="pill" onClick={() => update({ closed: st.closed.filter((x) => x !== d) })} title={t('remove')}>{d} ×</button>
                            ))}
                            <input type="date" className="h-8 rounded-md border border-input bg-transparent px-2" value={closedInput} onChange={(e) => setClosedInput(e.target.value)} />
                            <button type="button" className="btn btn-ghost h-8" disabled={!closedInput} onClick={() => { update({ closed: [...new Set([...st.closed, closedInput])].sort() }); setClosedInput(''); }}>{t('add')}</button>
                        </div>
                    </div>
                </div>
            </details>

            <details className="card p-4 text-[13px] leading-relaxed">
                <summary className="cursor-pointer font-semibold">{t('rules')}</summary>
                <div className="mt-3 flex flex-col gap-2 text-faint">
                    {(['rule1', 'rule2', 'rule3', 'rule4', 'rule5'] as const).map((k) => <p key={k}>{k === 'rule4' ? t(k, { day: fundingDayFor(cyc?.key ?? (today ?? '').slice(0, 7), funding ?? []) }) : t(k)}</p>)}
                </div>
            </details>
            </>}
        </div>
    );
}
