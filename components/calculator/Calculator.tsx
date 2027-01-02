'use client';

import { FinanceLink } from '@/components/finance/Workspace';
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import OrderTickets from '@/components/calculator/OrderTickets';
import { snapshot, ticketStatus } from '@/lib/order-ticket';
import { buyWeekEnd } from '@/lib/calendar/month';
import InfoTip, { TipText } from '@/components/ui/info-tip';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTimeZone, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import type { AllocationView } from '@/lib/market/allocation';
import { recordRegret, type RegretPrompt } from '@/lib/actions/behavior.actions';
import type { PolicyState } from '@/lib/actions/policy.actions';
import { useLiveQuotes } from '@/hooks/useLiveQuotes';
import { compareLive, freshOrderQuote, FINNHUB_POLL_MS, isRegularHours, shouldPollFinnhub, STREAM_SILENCE_MS, type LiveSource } from '@/lib/order-live';
import type { Reference } from '@/lib/market/reference';
import type { BaseRates } from '@/lib/base-rates';
import type { ExposureView } from '@/lib/market/exposure';
import { capOf, ladderFor, legPercent, orderFor, orderLine, DEFAULT_MARKUP, MARKUP_WINDOW, MARKUP_WINDOW_BEFORE, MARKUP_WINDOW_SINCE, type Order, type OrderFail, type LegInfo } from '@/lib/order-calc';
import { currentCycle, dayOfWeek, fundingDayFor, holidayOn, isTradingDay, nowInNewYork, ymd, type Cycle, type FundingSchedule } from '@/lib/nyse-calendar';
import { orderBudget } from '@/lib/order-budget';
import { brokerImportHref, entryHref } from '@/lib/profile-tabs';
import { cardGate, type CardGate } from '@/lib/order-guard';
import { cn } from '@/lib/utils';
import { markOrderPlaced, type OrderGuide } from '@/lib/actions/order-settings.actions';
import { displayDay, timeZoneLabel } from '@/lib/display-time';
import { DEFAULT_ORDER_SETTINGS, marketOpenAt, SYMBOL_RE, type OrderSettings, isPreviewStep } from '@/lib/order-settings';
import { rulesLineState } from '@/lib/rules-line';
import { DEFAULT_POLICY, basketOf, defaultSymbol, underweightHint } from '@/lib/policy';
import { buyInfoFor } from '@/lib/calendar/month';
import { setBoundaryChoice } from '@/lib/actions/boundary.actions';
import { boundaryLocked, boundaryOf, orderCycle, type BoundaryChoice as Choice, type BoundaryChoices } from '@/lib/boundary';
import OrderNotes, { type NoteLine } from '@/components/calculator/OrderNotes';
import CopyField from '@/components/calculator/CopyField';
import { publishCardLimits, readCardLimits } from '@/lib/chart/card-limits';
import BoundaryChoice from '@/components/calculator/BoundaryChoice';
import MonthCalendar from '@/components/calendar/MonthCalendar';
import { fetchAllocation, fetchBaseRates, fetchExposure, fetchOrderQuote, fetchReference, getBoundaryChoices, getFundingState, getOrderGuide, getOrderSettings, getPolicyState, getRegretPrompt, saveOrderSettings } from '@/lib/background/client';

// The weekly order card (requirements §3.6, §9 "下单卡的界面要求"). The first screen is this week's order with
// Symbol / Quantity / Limit as copy buttons; the only number typed in is this month's amount. Everything else is
// worked out (buy dates, markup) or fetched (the At Close price). Inputs are kept on the server per user (R12), so
// every browser shows the same order.

type Settings = OrderSettings;
const DEFAULTS: Settings = DEFAULT_ORDER_SETTINGS;
const SYM = SYMBOL_RE;
const usd = (c: number) => `${c < 0 ? '-' : ''}$${(Math.abs(c) / 100).toFixed(2)}`;
const cents = (v: string | undefined) => (v && !moneyProblem(v) && Number(v) > 0 ? Math.round(Number(v) * 100) : 0);
const SAVE_DELAY_MS = 800;
const MANUAL_TOLERANCE = 0.10;
/** A dollar input: '' (not filled) or a number > 0 with at most two decimals. The message key when it isn't. */
export function moneyProblem(v: string | undefined): null | 'notPositive' | 'notNumber' | 'tooManyDecimals' | 'tooLarge' {
    const s = (v ?? '').trim();
    if (!s) return null;
    if (!/^-?\d*(?:\.\d*)?$/.test(s) || !Number.isFinite(Number(s))) return 'notNumber';
    if (!(Number(s) > 0)) return 'notPositive';
    if (/^\d{10}/.test(s)) return 'tooLarge';
    if (/\.\d{3,}$/.test(s)) return 'tooManyDecimals';
    return null;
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
        lastStreamAt.current = null;
        const mountedAt = Date.now();
        let lastPoll = 0;
        let cancelled = false;
        const tick = async () => {
            const ny = nowInNewYork();
            const now = Date.now();
            rerender((n) => n + 1); // re-check whether the streamed price is still fresh
            if (!shouldPollFinnhub({ now, mountedAt, lastStreamAt: lastStreamAt.current, marketOpen: isRegularHours(ny.minutes, isTradingDay(ny.date), ny.date) })) return;
            if (now - lastPoll < FINNHUB_POLL_MS) return;
            lastPoll = now;
            const q = await fetchOrderQuote(symbol).catch(() => null);
            if (!cancelled) setFinnhub(q && freshOrderQuote(q.c, q.t, 3 * FINNHUB_POLL_MS)
                ? { symbol, price: q.c, at: q.t } : null);
        };
        const timer = setInterval(tick, 15_000);
        return () => { cancelled = true; clearInterval(timer); };
    }, [symbol]);

    useEffect(() => {
        if (streamed?.src === 'tiingo' && streamed.t && freshOrderQuote(streamed.c, streamed.t, STREAM_SILENCE_MS)) {
            lastStreamAt.current = streamed.t * 1000;
        }
    }, [symbol, streamed?.c, streamed?.t, streamed?.src]);

    if (streamed?.src === 'tiingo' && streamed.c && freshOrderQuote(streamed.c, streamed.t, STREAM_SILENCE_MS)) {
        return { price: streamed.c, source: 'tiingo' };
    }
    if (finnhub?.symbol === symbol && freshOrderQuote(finnhub.price, finnhub.at, 3 * FINNHUB_POLL_MS)) {
        return { price: finnhub.price, source: 'finnhub' };
    }
    return null;
}

export default function Calculator({ compact = false }: { compact?: boolean }) {
    const t = useTranslations('Calculator');
    const f = useTranslations('Finance');
    const [recordEarlier, setRecordEarlier] = useState(false);
    const [savingMark, setSavingMark] = useState(false);
    const [confirming, setConfirming] = useState('');
    const submitting = useRef(false);
    const locale = useLocale();
    const timeZone = useTimeZone() ?? 'UTC';
    const [st, setSt] = useState<Settings>(DEFAULTS);
    const [ready, setReady] = useState(false);
    const [ref, setRef] = useState<Record<string, Reference | null | 'loading'>>({});
    const [symInput, setSymInput] = useState('');
    const [today, setToday] = useState<string | null>(null);

    // Never seed an account with a previous browser user's budget.
    const synced = ready;
    const [settingsFailed, setSettingsFailed] = useState(false);
    const revision = useRef(0);
    const saves = useRef(Promise.resolve());
    const dirty = useRef(false);
    useEffect(() => {
        let active = true;
        getOrderSettings().then((server) => {
            if (!active) return;
            revision.current = server?.revision ?? 0;
            setSt(server ?? DEFAULTS);
            setToday(nowInNewYork().date);
            setReady(true);
        }).catch(() => { if (active) setSettingsFailed(true); });
        return () => { active = false; };
    }, []);
    useEffect(() => {
        if (!ready || !dirty.current || settingsFailed) return;
        const timer = setTimeout(() => {
            dirty.current = false;
            saves.current = saves.current.then(async () => {
                if (revision.current < 0) return;
                const result = await saveOrderSettings({ ...st, revision: revision.current });
                if (!result.ok) throw new Error('Settings changed');
                revision.current++;
            }).catch(() => {
                revision.current = -1;
                setSettingsFailed(true);
            });
        }, SAVE_DELAY_MS);
        return () => clearTimeout(timer);
    }, [st, ready, settingsFailed]);
    const update = (patch: Partial<Settings>) => {
        dirty.current = true;
        setChecked('');
        setConfirming('');
        setRecordEarlier(false);
        setSt(s => ({ ...s, ...(patch.sym && patch.sym !== s.sym ? { manual: {}, manualDate: undefined } : {}), ...patch }));
    };

    // The investment policy in force (T11) decides the order type and share mode, and the ETF basket (R7). A change
    // saved in Profile waits out its cooling-off period; until then the old version keeps applying here.
    // Test report BUG-02: a failed read is not "no policy saved". Until the policy is read there is no order at all
    // (the defaults — single limit, whole shares — would be the wrong order); a failure says so and offers a retry.
    const [policy, setPolicy] = useState<PolicyState | null | undefined>(undefined);
    const [policyFailed, setPolicyFailed] = useState(false);
    const loadPolicy = useCallback(() => {
        setPolicyFailed(false);
        getPolicyState().then(setPolicy).catch(() => setPolicyFailed(true));
    }, []);
    // Read at once, not after the order settings: waiting for them put 3–5 s before the rules line on a phone (N-3)
    useEffect(() => { loadPolicy(); }, [loadPolicy]);
    const policyReady = policy !== undefined && !policyFailed;
    const rulesState = rulesLineState(policy, policyFailed);
    const ruled = policy?.current ?? null;
    const inForce = ruled?.settings ?? DEFAULT_POLICY;
    // The basket chips wait for the policy too, so the default basket never shows as if it were the user's
    const basket = useMemo(() => (policyReady ? basketOf(inForce) : []), [inForce, policyReady]);
    // Target weights of the policy in force (R1): with several ETFs, the most underweight one
    const [allocation, setAllocation] = useState<AllocationView | null | undefined>(undefined);
    useEffect(() => { if (ready) fetchAllocation().then(setAllocation).catch(() => setAllocation(null)); }, [ready]);
    const missing = allocation?.missing ?? [];
    const incomplete = basket.length > 1 && (allocation === null || missing.length > 0 ||
        (allocation !== undefined && allocation.version !== (ruled?.version ?? null)));
    const under = incomplete ? null : underweightHint(inForce, allocation?.rows ?? []);
    // The symbol the card opens on, once both have loaded: with several ETFs and something held, the most
    // underweight; otherwise the policy's symbol. A symbol picked by hand before then is kept.
    const [picked, setPicked] = useState(false);
    const needsPick = incomplete && !picked;
    const defaulted = useRef(false);
    useEffect(() => {
        if (defaulted.current || policy === undefined || allocation === undefined) return;
        defaulted.current = true;
        if (picked || incomplete) return;
        setSt((s) => ({ ...s, sym: defaultSymbol(inForce, allocation?.rows ?? []) }));
    }, [policy, allocation, inForce, picked, incomplete]);
    // R66: without a saved policy the defaults apply (order_settings.plan / mode are no longer read)
    const planType = inForce.orderType;
    const shareMode = inForce.shares;
    const closed = useMemo(() => new Set(st.closed), [st.closed]);
    // The funding day (R9) from Profile, the same schedule the server uses; no dates until it has loaded
    const [funding, setFunding] = useState<FundingSchedule | null>(null);
    useEffect(() => { if (ready) getFundingState().then((f) => setFunding(f.schedule)).catch(() => setFunding([])); }, [ready]);
    // Boundary-week choices (R17): a merged week moves the card on to d1, with both amounts
    const [choosing, setChoosing] = useState(false);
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
    // "order placed" mark. The guide contains ledger facts, not the amount the user is editing.
    // Discard out-of-order replies and never show an executable order from a failed read.
    const [guide, setGuide] = useState<OrderGuide | null>(null);
    const [guideFailed, setGuideFailed] = useState(false);
    const [checked, setChecked] = useState('');
    const request = useRef(0);
    const loadGuide = useCallback(() => {
        const id = ++request.current;
        setChecked('');
        setGuide(null);
        setRecordEarlier(false);
        setConfirming('');
        setGuideFailed(false);
        getOrderGuide(sym).then(g => {
            if (id !== request.current) return;
            setGuide(g);
            setGuideFailed(!!g.failed);
        }).catch(() => { if (id === request.current) setGuideFailed(true); });
    }, [sym]);
    useEffect(() => { if (synced) loadGuide(); }, [synced, loadGuide, today]);

    const load1 = useCallback(async (s: string) => {
        setRef((r) => ({ ...r, [s]: r[s] && r[s] !== 'loading' ? r[s] : 'loading' }));
        const res = await fetchReference(s).catch(() => null);
        setRef((r) => ({ ...r, [s]: res }));
    }, []);
    useEffect(() => { if (ready) load1(sym); }, [ready, sym, load1]);
    useEffect(() => {
        const again = () => { if (document.visibilityState === 'visible') { setToday(nowInNewYork().date); load1(sym); loadGuide(); } };
        document.addEventListener('visibilitychange', again);
        const timer = setInterval(again, 30 * 60 * 1000);
        return () => { document.removeEventListener('visibilitychange', again); clearInterval(timer); };
    }, [sym, load1, loadGuide]);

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
        if (!ready || !policyReady || isBasket || sym in exposures) return;
        let cancelled = false;
        fetchExposure(sym).catch(() => null).then((x) => { if (!cancelled) setExposures((m) => ({ ...m, [sym]: x })); });
        return () => { cancelled = true; };
    }, [ready, policyReady, sym, isBasket, exposures]);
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
    const session = nowInNewYork();
    const awaitingQuote = !live && isRegularHours(session.minutes, isTradingDay(session.date), session.date);
    const r = ref[sym];
    const fetched = r && r !== 'loading' ? r : null;
    const manual = st.manualDate && st.manualDate !== cyc?.next ? undefined : st.manual[sym];
    // Bars more than one session old: no limit and no quantity, unless the close was typed in by hand (A3)
    const priceConflict = !manual && !!live && !!fetched?.closeCents && Math.abs(live.price * 100 / fetched.closeCents - 1) > 0.15;
    const stale = !manual && (!!fetched?.freshness.stale || priceConflict);
    // Test report BUG-04: a typed close far (over ±10%) from the fetched close or today's price makes no order until
    // it is confirmed once (a typo here would be a wrong limit at the broker).
    const [confirmedManual, setConfirmedManual] = useState<Record<string, string>>({});
    const manualRefCents = fetched?.closeCents || (live ? Math.round(live.price * 100) : 0);
    const manualOff = manual && cents(manual) > 0 && manualRefCents > 0 ? cents(manual) / manualRefCents - 1 : 0;
    const manualSuspect = !!manual && Math.abs(manualOff) > MANUAL_TOLERANCE && confirmedManual[sym] !== manual;
    const P = manual ? (manualSuspect ? 0 : cents(manual)) : stale ? 0 : fetched?.closeCents ?? 0;
    // G6 B5: today's corporate action is verified only by the feed's answer for today; a typed price does not
    // prove it, and no reference at all proves nothing either. The fallback is a manual attestation tied to
    // this symbol, buy date, reference date and price — any of those changing voids it.
    const [attest, setAttest] = useState<{ key: string; source: string; checked: boolean }>({ key: '', source: '', checked: false });
    const attestKey = [sym, cyc?.next, fetched?.date ?? 'manual', P].join('|');
    const attested = attest.checked && attest.key === attestKey && !!attest.source.trim();
    const actionUnknown = !attested && (fetched ? !!fetched.adjustmentUnknown : !!manual);
    const mk = fetched?.markup ?? DEFAULT_MARKUP;
    const cap = P > 0 ? capOf(P, mk) : 0;

    const next = cyc?.next ?? null;
    const M = cyc ? cents(st.month[cyc.key]) : 0;
    const over = next && st.over[next] ? cents(st.over[next]) : null;
    const checkKey = [next, sym, M, over, cap, planType, shareMode, guide?.account, guide?.version, guide?.cashCents, guide?.lastImportAt].join('|');
    const verified = checkKey === checked;
    const mismatch = !!guide && !guide.noPortfolio && !!cyc && (guide.next !== next || guide.activity?.asOf !== today);
    const usable = !guideFailed && !needsPick && (basket.length < 2 || allocation !== undefined || picked) && !!guide && !!cyc && !guide.noPortfolio && !mismatch && !choosing;
    const budget = useMemo(() => cyc && funding ? orderBudget({
        cycle: cyc, monthly: key => cents(st.month[key]), override: d => st.over[d] ? cents(st.over[d]) : null,
        cap, closed, funding, choices, ledger: usable ? guide : null, ladder: planType === 'ladder', verified,
    }) : null, [cyc, funding, st.month, st.over, cap, closed, choices, usable, guide, planType, verified]);
    const rolloverLink = <Link className="underline underline-offset-2" href={`/profile?tab=portfolio&portfolio=${encodeURIComponent(guide?.account ?? '')}#portfolio`}>{t('rolloverSettings')}</Link>;
    const plan = budget?.plan ?? {};
    const me = next ? plan[next] : undefined;
    const C = usable && M > 0 ? budget?.amount ?? 0 : 0;
    const k = Object.keys(plan).length;
    const isLast = !!me && me.index === me.count;

    const fmt = (s: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }) => {
        const [y, m, d] = s.split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale, { ...opts, timeZone: 'UTC' });
    };

    type Shown = (Order | OrderFail) & Partial<LegInfo>;
    let orders: Shown[] = [];
    let fallback = false;
    if (policyReady && C > 0 && P > 0 && (me || over != null)) {
        if (planType === 'ladder') { const l = ladderFor(C, P, shareMode, mk); orders = l.legs; fallback = l.fallback; }
        else orders = [orderFor(C, P, shareMode, mk)];
    }
    const isLadder = planType === 'ladder' && !fallback;
    const okOrders = orders.filter((o): o is Order & Partial<LegInfo> => o.ok);
    const reserved = okOrders.reduce((s, o) => s + o.reserved, 0);
    const lines = okOrders.map((o) => orderLine(sym, o, isLadder && o.leg !== 1 ? 'GTC' : 'Day'));
    // R39 + G6 B4/B5 guards: stale ledger, unknown cash, cash short, unverified corporate action. Trial
    // numbers stay visible; copy/marking wait for evidence.
    const freeCash = guide?.cashCents == null ? null : Math.max(0, guide.cashCents - (budget?.reservedOrders ?? 0));
    const gate: CardGate = guide ? cardGate({ importState: guide.importState, reservedCents: reserved, cashCents: freeCash, actionUnknown }) : null;
    const cashUnknown = !!guide && guide.cashCents == null && gate?.kind !== 'import_stale';
    const preview = !!guide && guide.buyDate !== next;
    // C-04 glue: an earlier order filling this week pauses this week's plan. It is not
    // this week's placed/filled step, and no copy/mark (已下单) button may show for it.
    const priorOrderFilled = !!guide?.priorOrderFilled && !guide.filled;
    // C-18/B1: import copy names this portfolio's actual source (嘉信 CSV / IBKR Flex / 手工).
    const brokerName = t(`brokerImportName.${guide?.source ?? 'generic'}`);
    const actionable = !!guide?.buyDate && !preview && !guide.placed && !guide.filled && !priorOrderFilled && usable && policyReady &&
        !gate && reserved > 0 && !savingMark && !budget?.done;
    const marker = [checkKey, reserved, lines.join('|')].join('|');
    const ledgerHref = '/ledger?' + new URLSearchParams({ tab: 'records', ...(guide?.account && { account: guide.account }), ...(guide?.buyDate && { from: guide.buyDate }) });
    const nextBuy = cyc?.dates.find((d) => d > (next ?? '') && plan[d]);
    // Against the highest limit on the card (leg 1 of a ladder): would the order fill at today's price?
    const topLimit = okOrders.reduce((m, o) => Math.max(m, o.L), 0);
    const liveCmp = live && topLimit ? compareLive(live.price, topLimit) : null;
    // R28: the decision chart on the stock page draws these limits as they are; it never works them out itself
    const limitsKey = next && today && okOrders.length && actionable ? `${sym}|${next}|${today}|${okOrders.map((o) => o.L).join(',')}` : '';
    // Test report BUG-13: once the card has no order for this symbol (amount or close cleared, a typed close not yet
    // confirmed, policy unread), the stored limits go too, so the stock page stops drawing an old "this week's limit".
    const cardSettled = ready && r !== 'loading' && policy !== undefined;
    useEffect(() => {
        if (!cardSettled) return;
        if (!limitsKey) {
            if (readCardLimits()?.symbol === sym) publishCardLimits(null);
            return;
        }
        const [symbol, buyDate, computedOn, list] = limitsKey.split('|');
        publishCardLimits({ symbol, buyDate, computedOn, limits: list.split(',').map(Number) });
    }, [cardSettled, limitsKey, sym]);

    const pick = (raw: string) => {
        const s = raw.trim().toUpperCase();
        if (!SYM.test(s)) return toast.error(t('badSymbol'));
        setPicked(true);
        update({ sym: s, recent: basket.includes(s) || st.recent.includes(s) ? st.recent : [s, ...st.recent].slice(0, 4) });
        setSymInput('');
    };

    // ---- calendar (R8: the shared month calendar; the same functions as the order above) ----
    const buyInfo = (s: string) => budget ? buyInfoFor(s, closed, funding ?? undefined, budget.planFor,
        d => d === next && me ? C : st.over[d] ? cents(st.over[d]) : null) : null;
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
            hint={next ? t('calNext', { date: fmt(next), amount: me && C > 0 ? usd(C) : '—' }) : undefined} />
    ) : null;

    const placeOrder = async () => {
        if (!guide?.buyDate || !actionable || submitting.current || confirming !== marker) return;
        submitting.current = true;
        setSavingMark(true);
        const carry = Math.min(budget?.carry ?? 0, reserved);
        try {
            await saves.current;
            if (revision.current < 0) return;
            const result = await markOrderPlaced(guide.buyDate, sym, {
                carry, ladder: isLadder, ticket: snapshot(okOrders), version: guide.version, account: guide.account,
                budgetCents: C, ...(attested && { actionAttested: { source: attest.source.trim() } }),
            });
            if (result.ok) toast.success(t('stepPlacedSaved'));
            else toast.error(f('error'));
        } catch { toast.error(t('saveFailed')); }
        finally {
            submitting.current = false;
            setSavingMark(false);
            setConfirming('');
            loadGuide();
        }
    };
    const choose = async (c: Choice) => {
        if (!boundary) return;
        setChoosing(true);
        const res = await setBoundaryChoice(boundary.last, c).catch(() => null);
        setChoosing(false);
        if (!res?.ok) return void toast.error(res && !res.ok && res.error === 'locked' ? t('boundaryLocked') : t('saveFailed'));
        setChoices((m) => ({ ...m, [boundary.last]: c }));
        loadGuide();
    };
    const boundaryRow = boundary && funding && budget ? (() => {
        const { basePlanFor } = budget;
        const lastAmount = basePlanFor(boundary.lastCycle.key, boundary.lastCycle.dates)[boundary.last]?.amount ?? 0;
        const d1Amount = basePlanFor(boundary.d1Cycle.key, boundary.d1Cycle.dates)[boundary.d1]?.amount ?? 0;
        const localOpen = marketOpenAt(boundary.last, timeZone);
        // G6 C3: once the last buy is placed, show the budget frozen at that time (265), not today's recomputed
        // split (200). Old tickets without a recorded budget say so; the reserve and paid amounts still show.
        const lastTicket = guide?.tickets?.find((o) => o.date === boundary.last);
        const lastState = lastTicket ? ticketStatus(lastTicket, guide?.executions ?? []) : null;
        const lastActivityPaid = guide?.activity?.buys.filter((b) => b.date === boundary.last).reduce((s, b) => s + b.spent, 0) ?? 0;
        const lastExecuted = (choices[boundary.last] ?? 'split') === 'split' && (!!lastTicket || lastActivityPaid > 0);
        const lastMonth = fmt(ymd(boundary.lastCycle.year, boundary.lastCycle.month, 1), { month: 'long' });
        const frozenBudget = lastTicket?.budgetCents ? usd(lastTicket.budgetCents) : t('budgetNotRecorded');
        const lastPaid = lastState?.paid || lastActivityPaid;
        return (
            <BoundaryChoice last={fmt(boundary.last)} d1={fmt(boundary.d1)}
                lastLabel={lastExecuted
                    ? t('boundaryLastDone', { month: lastMonth, budget: frozenBudget, paid: usd(lastPaid) })
                    : t('boundaryLast', { month: lastMonth, amount: lastAmount ? usd(lastAmount) : '—' })}
                detail={lastExecuted ? t('boundaryDetail', {
                    planned: lastAmount ? usd(lastAmount) : '—', budget: frozenBudget,
                    reserved: lastTicket ? usd(lastTicket.legs.reduce((s, l) => s + l.reserved, 0)) : '—',
                    paid: usd(lastPaid), held: usd(lastState?.held ?? 0),
                }) : undefined}
                d1Label={t('boundaryFirst', { month: fmt(ymd(boundary.d1Cycle.year, boundary.d1Cycle.month, 1), { month: 'long' }), amount: d1Amount ? usd(d1Amount) : '—' })}
                choice={choices[boundary.last] ?? 'split'} locked={boundaryLocked(boundary.last, new Date())}
                lockAt={`${fmt(localOpen.date)} ${localOpen.time} ${timeZoneLabel(locale, timeZone)}`} busy={choosing} onChoose={choose} />
        );
    })() : null;

    if (settingsFailed) return <button type="button" className="card p-4" onClick={() => window.location.reload()}>{t('settingsReload')}</button>;
    if (!ready) return <div className="card h-64 animate-pulse" aria-busy="true" />;

    // Test report BUG-12: min=0 on a number input is not enforced while typing; say what is wrong under the field
    const fieldError = (v: string | undefined) => {
        const problem = moneyProblem(v);
        return problem ? <span className="text-[12px] text-down" role="alert">{t(`money.${problem}`)}</span> : null;
    };

    // One order as the card shows it. `copy` false (R39, cash short): the numbers stay readable, with no copy buttons.
    const orderBox = (o: Shown, i: number, opts: { ladder: boolean; gate: CardGate; amountC: number }) => {
        const copy = actionable && !opts.gate;
        if (!o.ok) return <div key={i} className="card p-4 text-[14px] text-down">{t('underOne', { symbol: sym, amount: usd(opts.amountC) })}</div>;
        const tif = opts.ladder && o.leg !== 1 ? 'GTC' : 'Day';
        const qty = o.mode === 'amt' ? (o.amount / 100).toFixed(2) : o.mode === 'frac' ? (o.qh / 100).toFixed(2) : String(o.n);
        const pct = ((o.L / P - 1) * 100).toFixed(2);
        const field = (label: string, value: string, big = false) => copy
            ? <CopyField label={label} value={value} big={big} />
            : <div className="flex flex-col gap-0.5 rounded-md border border-line px-2.5 py-1.5"><span className="text-[11px] text-faint">{label}</span><span className={cn('num', big ? 'text-[18px]' : 'text-[15px]')}>{value}</span></div>;
        return (
            <div key={i} className={cn('card flex flex-col gap-2.5 p-3.5', !!opts.gate && 'border-down/60')}>
                {i === 0 && cashShortLine(opts.gate)}
                <div className="flex items-center justify-between text-[13px]">
                    <b>{opts.ladder ? (o.merged?.length ? t('legMerged', { leg: o.leg ?? 1, pct: legPercent({ leg: o.leg ?? 1, merged: o.merged }), from: o.merged.join(t('legJoin')) }) : t('leg', { leg: o.leg ?? 1, pct: legPercent({ leg: o.leg ?? 1 }) })) : copy ? t('tapToCopy') : opts.gate ? t('noCopy') : f('preview')}</b>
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
            <Link href={brokerImportHref(guide?.account, guide?.source)} className="self-start underline">{t('importStaleLink', { broker: brokerName })}</Link>
        </div>
    );
    const cashShortLine = (g: CardGate) => g?.kind === 'cash_short'
        ? <p className="text-[13px] font-semibold text-down" data-guard="cash_short">{t('cashShort', { reserved: usd(g.reservedCents), cash: usd(g.cashCents) })}</p>
        : null;

    // G6 C1: step 3 is linking (核销), not merely posting (入账). A posted-but-unlinked fill keeps the step
    // open and points at the ticket; the regret question waits until the link is done.
    const currentTicketEarly = guide?.tickets?.find(order => order.date === guide.buyDate);
    const ticketPending = !!currentTicketEarly && ticketStatus(currentTicketEarly, guide?.executions ?? []).held > 0;
    const stepFilledDone = !!guide?.filled && !ticketPending;
    const steps = !compact && cyc ? [
        { key: 'amount', done: M > 0, text: M > 0 ? t('stepAmountDone', { amount: usd(M) }) : t('stepAmount') },
        // G5/B3 minimal date-wording fix: on a non-buy day the step names the preview date the card shows,
        // not the past buy date. (Calculator otherwise belongs to G6.)
        { key: 'placed', done: !!guide?.placed, text: isPreviewStep(guide?.buyDate ?? null, next, today, !!guide?.placed) ? t('stepPlacedPreview', { date: fmt(next!) }) : !guide?.buyDate ? t(guide?.placed ? 'stepPlacedDoneNoDate' : 'stepPlacedNoDate') : guide.placed ? t('stepPlacedDone', { date: fmt(guide.buyDate) }) : t('stepPlaced', { date: fmt(guide.buyDate) }) },
        { key: 'filled', done: stepFilledDone, text: stepFilledDone ? t('stepFilledDone', { symbol: sym }) : guide?.filled ? t('stepFilledPending', { symbol: sym }) : priorOrderFilled ? t('stepPriorFilled') : t('stepFilled', { symbol: sym, broker: brokerName }) },
    ] : [];

    // R22: every explanation under the order goes in one card, one line each, in this order; a line with nothing to
    // say is left out. The live price is a reference, not an alarm: neutral, never red.
    const notes: NoteLine[] = [
        planType === 'ladder' && fallback && orders[0]?.ok ? { key: 'ladderFallback', text: t('ladderFallback') } : null,
        ...(isLadder ? orders.filter((o) => o.merged?.length).map((o) => ({ key: `ladderMerged-${o.leg}`, text: t('ladderMerged', { from: o.merged!.join(t('legJoin')), into: o.leg ?? 1, count: orders.length }) })) : []),
        isLadder ? { key: 'ladderSweep', text: t('ladderSweep') } : null,
        guide?.importState.state === 'never' ? { key: 'importNever', text: t('importNever', { broker: brokerName }) } : null,
        liveCmp ? {
            key: 'live',
            text: (liveCmp.kind === 'fills'
                ? t('liveFills', { price: usd(liveCmp.priceCents), limit: usd(liveCmp.limitCents) })
                : t('liveAbove', { price: usd(liveCmp.priceCents), limit: usd(liveCmp.limitCents), pct: (liveCmp.pct * 100).toFixed(2) }))
                + ` · ${live!.source === 'tiingo' ? t('liveViaTiingo') : t('liveViaFinnhub')}`,
        } : awaitingQuote && topLimit ? { key: 'live', text: t('liveUnavailable') } : null,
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


    const explanation = (
        <>
                {usable && budget && M > 0 && me && !budget.unavailable && !budget.done && gate?.kind !== 'import_stale' && (
                    <div className="flex flex-col gap-1 text-[13px] text-faint" data-budget>
                        {C > 0 && <strong className="num text-ink">{t('budgetThisBuy', { amount: usd(C) })}</strong>}
                        {budget.rolling ? <>
                            <p>{t('budgetFlow', { spent: usd(budget.spent), available: usd(budget.available), n: budget.remaining })}</p>
                            {guide?.cashCents != null && <div className="space-y-1" data-rollover={guide.rolloverMode ?? 'off'}>
                                <p>{t('cashAndRollover', { cash: usd(guide.cashCents), amount: usd(budget.rollover) })} · {rolloverLink}</p>
                                {guide.opening && guide.rolloverMode !== 'off' && <details>
                                    <summary className="cursor-pointer">{t('openingBreakdown')}</summary>
                                    <p>{t('openingCash', { principal: usd(guide.opening.principal), dividends: usd(guide.opening.dividends), other: usd(guide.opening.other) })}</p>
                                    {budget.mergedFromOpening > 0 && <p>{t('openingMerged', { amount: usd(budget.mergedFromOpening) })}</p>}
                                </details>}
                                {budget.reserve > 0 && <p>{t('cashReserve', { amount: usd(budget.reserve) })}</p>}
                                {budget.priorDrip > 0 && <p>{t('priorDrip', { amount: usd(budget.priorDrip) })}</p>}
                            </div>}
                            {guide?.reinvestmentMode === 'dca' && <p data-dividend-credit>{t('dividendCredit', { amount: usd(budget.dividendCredit) })}</p>}
                            {budget.dividendReserve > 0 && <p data-dividend-reserve>{t('dividendReserve', { amount: usd(budget.dividendReserve) })}</p>}
                            {budget.held > 0 && <p>{t('budgetHeld', { amount: usd(budget.held) })}</p>}
                            {guide?.cashCents != null && guide.cashCents - budget.carry - budget.dividendReserve - budget.reserve - budget.priorDrip < M + budget.dividendCredit + budget.rollover - budget.spent &&
                                <p>{t('budgetCashCap', { amount: usd(guide.cashCents) })}</p>}
                        </> : <p>{t('budgetFixed')}</p>}
                        {budget.carry > 0 && <p>{t('budgetCarry', { amount: usd(budget.carry) })}</p>}
                        {((budget.missing && budget.rolling) || budget.pending) && (
                            <div className="space-y-2">
                                <p>{t('lastImportAt', { date: guide?.lastImportAt ? new Date(guide.lastImportAt).toLocaleString(locale, { timeZone }) : guide?.lastImport ?? '—' })}</p>
                                <div className="flex flex-wrap gap-3">
                                    <Link className="underline" href={`/ledger${guide?.account ? '?account=' + encodeURIComponent(guide.account) : ''}#records`}>{t('checkFills')}</Link>
                                    <Link className="underline" href={brokerImportHref(guide?.account, guide?.source)}>{t('updateBroker', { broker: brokerName })}</Link>
                                </div>
                                <label className="flex items-start gap-2 text-ink">
                                    <input type="checkbox" className="mt-1" checked={verified} onChange={e => setChecked(e.target.checked ? checkKey : '')} />
                                    {t('budgetVerified')}
                                </label>
                            </div>
                        )}
                    </div>
                )}
        </>
    );
    const currentTicket = guide?.tickets?.find(order => order.date === guide.buyDate);
    const posted = !!guide?.filled;
    const earlier = !!(guide?.buyDate && next && guide.buyDate < next && !guide.placed && !posted && !priorOrderFilled && usable && M > 0);
    const saveEarlier = async () => {
        if (!earlier || !recordEarlier || submitting.current || !guide?.buyDate) return;
        submitting.current = true;
        setSavingMark(true);
        try {
            const result = await markOrderPlaced(guide.buyDate, sym, { carry: 0, ladder: isLadder, account: guide.account, version: guide.version });
            if (result.ok) toast.success(t('stepPlacedSaved'));
            else toast.error(f('error'));
        } catch { toast.error(t('saveFailed')); }
        finally { submitting.current = false; setSavingMark(false); loadGuide(); }
    };
    const priceDate = fetched?.freshness.lastDate;
    const budgetPanel = !compact && (
        <aside className="finance-card plan-budget">
            <div className="finance-line"><h2>{f('cashBridge')}</h2><FinanceLink href={ledgerHref}>{f('checkLedger')}</FinanceLink></div>
            {usable && budget && !budget.unavailable && gate?.kind !== 'import_stale' ? <>
                <p className="finance-note">{budget.rolling ? f('netAvailable') : f('cycleAmount')}</p>
                <strong className="finance-figure">{M > 0 ? usd(budget.rolling ? budget.available : M) : '—'}</strong>
                {guide?.importState.state === 'never' && <p className="finance-note">{f('noHistory')}</p>}
                <dl className="finance-facts">
                    <div><dt>{f('ledgerCash')}</dt><dd>{guide?.cashCents == null ? '—' : usd(guide.cashCents)}</dd></div>
                    {!!budget.reservedOrders && <div><dt>{f('orderHold')}</dt><dd>−{usd(budget.reservedOrders)}</dd></div>}
                    {!!budget.reserve && <div><dt>{f('afterReserve')}</dt><dd>{freeCash == null ? '—' : usd(freeCash - budget.reserve)}</dd></div>}
                    <div><dt>{f('cycleAmount')}</dt><dd>{usd(M)}</dd></div>
                    {!!budget.rollover && <div><dt>{f('rollover')}</dt><dd>+{usd(budget.rollover)}</dd></div>}
                    {!!budget.dividendCredit && <div><dt>{f('addCredit')}</dt><dd>+{usd(budget.dividendCredit)}</dd></div>}
                    <div><dt>{f('cycleSpent')}</dt><dd>{usd(budget.spent)}</dd></div>
                    {!!budget.held && <div><dt>{f('held')}</dt><dd>{usd(budget.held)}</dd></div>}
                    {!budget.done && C > 0 && <div><dt>{f('directBudget')}</dt><dd>{usd(C)}</dd></div>}
                </dl>
                {budget.pending || budget.missing ? explanation : <details className="finance-fold">
                    <summary>{f('scope')}</summary>{explanation}{(!me || !M || budget.done) && rolloverLink}
                </details>}
            </> : <p className="finance-note" aria-busy={!guide && !guideFailed}>{guideFailed || guide ? f('unknown') : '—'}</p>}
        </aside>
    );
    // G6 B4/B5: the gate reasons sit beside the copy buttons, not in the notes or parameter area below.
    const priceSource = manual ? t('actionManualSource') : t('actionAutoSource');
    const actionLine = attested ? t('actionAttested', { source: attest.source.trim() })
        : !actionUnknown && fetched ? t('actionStatusOk', { date: fetched.date, source: priceSource, adjustment: fetched.adjustment ? t('actionAdjusted') : '' })
        : null;
    const gatePanel = !preview && reserved > 0 && (cashUnknown || actionUnknown || actionLine) ? (
        <div className="card flex flex-col gap-2 p-3.5 text-[13px]">
            {cashUnknown && (
                <div data-guard="cash_unknown" className="flex flex-col gap-1.5">
                    <p className="font-semibold text-down">{t('cashUnknown', { reserved: usd(reserved) })}</p>
                    <p className="flex flex-wrap gap-3">
                        <Link className="underline" href={brokerImportHref(guide?.account, guide?.source)}>{t('cashUnknownImport', { broker: brokerName })}</Link>
                        {guide?.account && <Link className="underline" href={entryHref(guide.account)}>{t('cashUnknownManual')}</Link>}
                    </p>
                </div>
            )}
            {actionUnknown ? (
                <div data-guard="action_unknown" className="flex flex-col gap-1.5">
                    <p className="font-semibold text-down">{t('actionStatusUnknown', { date: fetched?.date ?? next ?? '—', source: priceSource })}</p>
                    <p className="flex flex-wrap items-center gap-3">
                        <button type="button" className="btn btn-ghost h-7" onClick={() => { load1(sym); loadGuide(); }}>
                            <RefreshCw className="size-3.5" /> {t('actionRefresh')}
                        </button>
                    </p>
                    <label className="flex flex-col gap-1">
                        <span className="text-faint">{t('actionAttestSource')}</span>
                        <input className="h-9 rounded-md border border-input bg-transparent px-2.5" maxLength={100}
                            value={attest.key === attestKey ? attest.source : ''}
                            onChange={(e) => setAttest({ key: attestKey, source: e.target.value, checked: false })} />
                    </label>
                    <label className="flex items-start gap-2">
                        <input type="checkbox" className="mt-0.5" disabled={!attest.source.trim() || attest.key !== attestKey}
                            checked={attested}
                            onChange={(e) => setAttest((a) => ({ ...a, key: attestKey, checked: e.target.checked }))} />
                        {t('actionAttest')}
                    </label>
                </div>
            ) : actionLine && <p className="text-faint" data-action-status>{actionLine}</p>}
        </div>
    ) : null;
    return (
        <div className={compact ? 'flex flex-col gap-3' : 'finance-stack plan-body'}>
            {steps.length > 0 && (
                <ol className="finance-card plan-steps" aria-label={t('stepsLabel')}>
                    {steps.map((step, i) => (
                        <li key={step.key} className={cn('flex flex-wrap items-center gap-2', step.done ? 'text-up' : '')}>
                            <span aria-hidden className="num w-5">{step.done ? '✓' : `${i + 1}.`}</span>
                            <span>{step.text}</span>
                            {step.key === 'filled' && !step.done && guide?.placed && (guide.filled && ticketPending && guide.buyDate ? (
                                <a href={`#order-${guide.buyDate}`} className="underline">{t('stepFilledLinkPending')}</a>
                            ) : (
                                <Link href={brokerImportHref(guide.account, guide.source)} className="underline">{t('stepFilledLink', { broker: brokerName })}</Link>
                            ))}
                        </li>
                    ))}
                    {/* R22 + G6 C-19: the regret question comes after the fill is linked, never before the check */}
                    {guide?.filled && regret && !ticketPending && (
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
            {!compact && guide && !!guide.tickets?.length && <OrderTickets guide={guide} refresh={loadGuide} />}
            {!compact && earlier && <div className="finance-notice">
                <div><strong>{guide?.buyDate} · {sym} · {f('missing')}</strong><p className="finance-note">{f('historyHelp')}</p></div>
                <div className="finance-inline"><FinanceLink href={ledgerHref}>{f('checkLedger')}</FinanceLink>
                    <button className="btn" onClick={() => setRecordEarlier(true)}>{f('oldMark')}</button></div>
                <Dialog open={recordEarlier} onOpenChange={v => { if (!savingMark) setRecordEarlier(v); }}>
                    <DialogContent>
                        <DialogTitle>{f('oldMark')} · {guide?.buyDate} · {sym}</DialogTitle>
                        <DialogDescription>{f('historyHelp')} {f('markHelp')}</DialogDescription>
                        <DialogFooter>
                            <button className="btn" disabled={savingMark} onClick={() => setRecordEarlier(false)}>{f('cancel')}</button>
                            <button className="btn btn-primary" disabled={savingMark} onClick={saveEarlier}>{f('confirmMark')}</button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </div>}
            {!compact && guide && !currentTicket && (guide.placed || posted || priorOrderFilled) && (
                <div className="finance-card finance-line" data-prior-order>
                    <div><h2>{guide.buyDate} · {posted ? f('filledWeek') : priorOrderFilled ? t('stepPriorFilled') : f('currentMark')}</h2>
                        {priorOrderFilled ? <p className="finance-note">{t('priorOrderFilled')}</p>
                            : !posted && <p className="finance-note">{f('legacy')}</p>}</div>
                    <FinanceLink href={ledgerHref}>{f('viewHistory')}</FinanceLink>
                </div>
            )}
            <div className={compact ? 'contents' : 'plan-layout'}>
                {/* 1. This week's order: first screen, no scrolling (R22: steps, the order; on Overview then the boundary choice) */}
                <section className="hatch">
                    <div className="section-head">
                        <div className="min-w-0">
                            {compact ? <h1 className="section-title">{t('title')}</h1> :
                                <h2 className="section-title">{sym} · {preview ? f('next') : f('weekOrder')}</h2>}
                            <p className="section-sub">
                                {!next ? '' : me || over != null ? t('when', { date: fmt(next), index: me?.index ?? '?', count: me?.count ?? cyc!.dates.length }) : t('whenSkip', { date: fmt(next) })}
                            </p>
                            {next && (me || over != null) && (() => {
                                const localOpen = marketOpenAt(next, timeZone);
                                return <p className="section-sub num">{preview || guide?.placed || !actionable ?
                                    f('openTime', { date: fmt(localOpen.date), time: localOpen.time, zone: timeZoneLabel(locale, timeZone) }) :
                                    t('placeBy', { date: fmt(localOpen.date), time: localOpen.time, zone: timeZoneLabel(locale, timeZone), season: localOpen.summer ? 'summer' : 'winter' })}</p>;
                            })()}
                        </div>
                    </div>
                    {!compact && usable && <div className="plan-intro">
                        {preview && <p className="text-warn mb-2">{guide?.buyDate ? f('newPreview') : f('noWeek')}</p>}
                        <div className="finance-line">
                            <div>
                                <p className="finance-note">{f('reserved')}</p>
                                <p className="finance-figure">{reserved > 0 && !gate ? usd(reserved) : '—'}</p>
                            </div>
                            <div className="text-end"><p className="finance-note">{f('basisPrice')} · {manual ? f('manualSource') : priceDate ?? '—'}</p>
                                <b className="text-[18px]">{P ? usd(P) : '—'}</b></div>
                        </div>
                    </div>}
                    {incomplete && <p className="text-sm text-down" role="status" data-guard="allocation_missing">
                        {missing.length ? t('missingQuotes', { symbols: missing.join(', ') }) : t('allocationUnknown')}
                    </p>}
                    <div className="flex flex-col gap-2.5" aria-live="polite">
                        {policyFailed ? (
                            <div className="card flex flex-col gap-1.5 p-4 text-[14px] text-down" role="alert" data-guard="policy_failed">
                                <p>{t('policyFailed')}</p>
                                <button type="button" className="btn btn-ghost h-7 self-start" onClick={loadPolicy}><RefreshCw className="size-3.5" /> {t('refresh')}</button>
                            </div>
                        ) : guideFailed || mismatch ? (
                            <div className="card flex flex-col gap-2 p-4 text-sm text-down" role="alert" data-guard="budget_failed">
                                {guide?.contradictoryFill
                                    ? <Link className="underline" href={`/ledger?tab=reconcile${guide.account ? '&account=' + encodeURIComponent(guide.account) : ''}`}>{t('contradictoryFill')}</Link>
                                    : guide?.reconciliationConflict
                                    ? <Link className="underline" href={`/ledger?tab=reconcile${guide.account ? '&account=' + encodeURIComponent(guide.account) : ''}`}>{t('reconciliationConflict')}</Link>
                                    : guide?.reinvestmentConflict ? <Link className="underline" href="/ledger?tab=reconcile">{t('reinvestmentConflict')}</Link> : t('budgetFailed')}
                                <button type="button" className="btn btn-ghost h-7 self-start" onClick={mismatch ? () => window.location.reload() : loadGuide}>{t('refresh')}</button>
                            </div>
                        ) : !guide || !cyc || choosing || (basket.length > 1 && allocation === undefined && !picked) || (policy === undefined && M > 0 && P > 0) ? (
                            <div className="card h-24 animate-pulse" aria-busy="true" />
                        ) : guide?.noPortfolio ? (
                            <div className="card flex flex-col gap-1.5 p-4 text-[14px]" data-guard="no_portfolio">
                                <p>{t('noEtfPortfolio')}</p>
                                <Link href="/profile?tab=portfolio" className="self-start underline">{t('noEtfPortfolioLink')}</Link>
                            </div>
                        ) : needsPick ? (
                            <p className="card p-4 text-sm" data-guard="pick_symbol">{t('pickManually')}</p>
                        ) : guide.placed && !preview ? (
                            <div className="card p-4 text-sm" data-guard="buy_recorded">
                                <p>{guide.filled ? f('filledWeek') : f('currentMark')}</p>
                                <FinanceLink href={ledgerHref}>{f('checkLedger')}</FinanceLink>
                            </div>
                        ) : priorOrderFilled && !preview ? (
                            <div className="card p-4 text-sm" data-guard="prior_order_filled">
                                <p>{t('priorOrderFilled')}</p>
                                <FinanceLink href={ledgerHref}>{f('checkLedger')}</FinanceLink>
                            </div>
                        ) : gate?.kind === 'import_stale' ? staleImport : budget?.unavailable ? (
                            <div className="card space-y-2 p-4 text-sm" role="alert" data-guard="rollover_unavailable">
                                <p>{t('rolloverUnavailable')}</p>
                                <Link className="me-3 underline" href={brokerImportHref(guide.account, guide.source)}>{t('updateBroker', { broker: brokerName })}</Link>
                                {rolloverLink}
                            </div>
                        ) : budget?.done ? (
                            <p className="card p-4 text-sm" data-guard="buy_recorded">{t('budgetDone', { date: fmt(cyc.next) })}</p>
                        ) : budget?.invalid && M > 0 ? (
                            <p className="card p-4 text-sm text-down" role="alert" data-guard="over_budget">{t('budgetInvalid', { amount: usd(budget.available + budget.carry) })}</p>
                        ) : me && budget?.pending && !verified ? (
                            <p className="card p-4 text-sm" data-guard="budget_pending">{t('budgetPending')}</p>
                        ) : manualSuspect ? (
                            <div className="card flex flex-col gap-1.5 p-4 text-[14px] text-down" role="alert" data-guard="manual_far">
                                <p>{t('manualFar', { price: usd(cents(manual)), ref: usd(manualRefCents), pct: (manualOff * 100).toFixed(1) })}</p>
                                <button type="button" className="btn btn-ghost h-7 self-start" onClick={() => setConfirmedManual((m) => ({ ...m, [sym]: manual! }))}>{t('manualFarConfirm')}</button>
                            </div>
                        ) : priceConflict ? (
                            <div className="card p-4 text-down">{t('priceConflict')}</div>
                        ) : stale ? (
                            <div className="card p-4 text-[14px] text-down">{t('stale', { date: fetched?.freshness.lastDate ? fmt(fetched.freshness.lastDate) : '—' })}</div>
                        ) : M > 0 && P > 0 && !me && over == null ? (
                            <div className="card p-4 text-[14px]">{t('skipWeek', { amount: usd(M), k, date: next ? fmt(next) : '' })}{nextBuy ? ` ${t('nextBuy', { date: fmt(nextBuy), amount: usd(plan[nextBuy].amount) })}` : ''}</div>
                        ) : M > 0 && me && budget?.rolling && !C ? (
                            <p className="card p-4 text-sm" data-guard="budget_empty">{budget.held || budget.reservedOrders ? f('checkHold') : t('budgetEmpty')}</p>
                        ) : !(C > 0 && P > 0) ? (
                            <div className="card p-4 text-[14px] text-faint">{t('empty', { symbol: sym })}</div>
                        ) : (
                            <>
                                {orders.map((o, i) => orderBox(o, i, { ladder: isLadder, gate, amountC: C }))}
                                {gatePanel}
                                {actionable && (
                                    <div className="plan-cta">
                                        <div className="finance-inline">
                                            <button type="button" className="btn btn-primary" onClick={async () => {
                                                try { await navigator.clipboard.writeText(lines.join('\n')); toast.success(t('copiedAll')); }
                                                catch { toast.error(t('copyFailed')); }
                                            }}>{lines.length > 1 ? t('copyAll', { count: lines.length }) : f('copyOrder')}</button>
                                            {!compact && <button type="button" className="btn" onClick={() => setConfirming(marker)}>{f('mark')}</button>}
                                        </div>
                                        {!compact && <p className="finance-note mt-2">{f('markHelp')}</p>}
                                    </div>
                                )}
                            </>
                        )}
                        {compact && explanation}
                        {!compact && <a className="finance-link mx-4 mb-4 self-start" href="#order-inputs">{f('viewInputs')}</a>}
                    </div>
                </section>
                {budgetPanel}
            </div>
            <Dialog open={!!confirming && confirming === marker && (actionable || savingMark)} onOpenChange={open => { if (!open && !savingMark) setConfirming(''); }}>
                <DialogContent>
                    <DialogTitle>{f('mark')} · {guide?.buyDate}</DialogTitle>
                    <DialogDescription>{f('markHelp')}</DialogDescription>
                    {lines.map(line => <p key={line} className="font-mono text-sm">{line}</p>)}
                    <strong>{f('reserved')} · {usd(reserved)}</strong>
                    {actionLine && <p className="text-sm text-faint" data-action-status>{actionLine}</p>}
                    <DialogFooter>
                        <button className="btn" disabled={savingMark} onClick={() => setConfirming('')}>{f('cancel')}</button>
                        <button className="btn btn-primary" disabled={!actionable} onClick={placeOrder}>{f('confirmMark')}</button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            {compact && boundaryRow}
            {policyReady && !stale && !guide?.noPortfolio && gate?.kind !== 'import_stale' && C > 0 && P > 0 && <OrderNotes lines={notes} label={t('notesTitle')} />}

            {compact ? (<>
                <p className="text-[13px] text-faint">
                    {M > 0 ? t('summary', { amount: usd(M), k, n: cyc?.dates.length ?? 0 }) : t('summaryEmpty')}{' '}
                    <Link href="/plan" className="underline">{t('openPlan')}</Link>
                </p>
                {calendar && <div className="card p-4">{calendar}</div>}
            </>) : <>
            {/* 2. The one input */}
            {cyc && usable && <section className="finance-card">
                <div className="finance-line"><h2>{f('progress')} · {cyc.key}</h2><FinanceLink href={ledgerHref}>{f('records')}</FinanceLink></div>
                <div className="plan-week">
                    {cyc.dates.map((date, i) => {
                        const until = buyWeekEnd(date);
                        const end = cyc.dates[i + 1] && cyc.dates[i + 1] < until ? cyc.dates[i + 1] : until;
                        const fills = guide?.activity?.buys.filter(b => b.date >= date && b.date < end) ?? [];
                        const placed = guide?.activity?.placed.some(m => m.date === date);
                        const state = fills.length ? 'posted' : placed ? 'currentMark' : !plan[date] ? 'skip' : date === next ? 'thisSlot' : date < (today ?? '') ? 'unknown' : 'scheduled';
                        return <Link key={date} prefetch={false} className="plan-slot" data-slot={state}
                            href={{ pathname: '/ledger', query: { tab: 'records', account: guide?.account, from: date, to: new Date(Date.parse(end) - 86400000).toISOString().slice(0, 10) } }}>
                            <span>{fmt(date)}</span>
                            <b>{fills.length ? usd(fills.reduce((sum, b) => sum + b.spent, 0)) :
                                guide?.reservations?.[date] != null ? usd(guide.reservations[date]) :
                                    !placed && date >= (today ?? '') && plan[date] && !budget?.unavailable && !gate && !budget?.invalid && !(budget?.pending && !verified) ? usd(plan[date].amount) : '—'}</b>
                            <small>{f(state)}</small>
                        </Link>;
                    })}
                </div>
            </section>}
            <div className="finance-duo">
            <div id="order-inputs" className="finance-card finance-stack">
                <h2>{f('parameters')}</h2>
                {!!manual && <p className="finance-note">{f('manualNote')}</p>}
                {guide?.reinvestmentModeMismatch && <p role="status" className="text-amber-400">{t('modeMismatch')}</p>}
                {guide?.reinvestmentMode === 'dca' && <p className="text-faint">{t('creditTiming')}</p>}
                <div className="grid grid-cols-2 gap-3">
                    <label className="flex flex-col gap-1">
                        <span className="text-faint">{t('monthlyAmount', { month: cyc ? fmt(ymd(cyc.year, cyc.month, 1), { month: 'long' }) : '' })}</span>
                        <input className="num h-10 rounded-md border border-input bg-transparent px-3 text-[16px]" type="number" inputMode="decimal" min={0} step="0.01"
                            placeholder={guide?.prefill && cyc && guide.cycleKey === cyc.key ? guide.prefill.amount : undefined}
                            aria-invalid={!!moneyProblem(cyc ? st.month[cyc.key] : '')}
                            value={cyc ? st.month[cyc.key] ?? '' : ''} onChange={(e) => cyc && update({ month: { ...st.month, [cyc.key]: e.target.value } })} />
                        {fieldError(cyc ? st.month[cyc.key] : '')}
                    </label>
                    <label className="flex flex-col gap-1">
                        <span className="text-faint">{t(fetched?.adjustment ? 'adjustedClose' : 'atClose')}</span>
                        <input className="num h-10 rounded-md border border-input bg-transparent px-3 text-[16px]" type="number" inputMode="decimal" min={0} step="0.01"
                            value={manual ?? (fetched && !stale ? (fetched.closeCents / 100).toFixed(2) : '')}
                            aria-invalid={!!moneyProblem(manual)}
                            onChange={(e) => { const m: Record<string, string> = {}; setConfirmedManual({}); if (e.target.value === '') delete m[sym]; else m[sym] = e.target.value; update({ manual: m, manualDate: next ?? undefined }); }} />
                        {fieldError(manual)}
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
                            aria-invalid={!!moneyProblem(next ? st.over[next] : '')}
                            onChange={(e) => { if (!next) return; const o = { ...st.over }; if (e.target.value === '') delete o[next]; else o[next] = e.target.value; update({ over: o }); }} />
                        {fieldError(next ? st.over[next] : '')}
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
                    <button type="button" className="btn btn-ghost h-7" onClick={() => { const m = { ...st.manual }; delete m[sym]; update({ manual: m, manualDate: next ?? undefined }); load1(sym); loadGuide(); }}>
                        <RefreshCw className="size-3.5" /> {t('refresh')}
                    </button>
                </p>
                <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={t('whichEtf')}>
                    {[...basket, ...st.recent.filter((s) => !basket.includes(s))].map((s) => (
                        <button key={s} type="button" role="radio" aria-checked={s === sym} className={cn('btn btn-ghost mono h-8', s === sym && 'is-on')} onClick={() => { setPicked(true); update({ sym: s }); }}>{s}</button>
                    ))}
                    <input className="mono h-8 w-24 rounded-md border border-input bg-transparent px-2 uppercase" placeholder={t('symbolPlaceholder')} maxLength={10} value={symInput}
                        onChange={(e) => setSymInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); pick(symInput); } }} aria-label={t('anySymbol')} />
                </div>
                <p>
                    {M > 0
                        ? t('summary', { amount: usd(M), k, n: cyc?.dates.length ?? 0 }) + (me && C > 0 ? ' ' + t('thisBuy', { index: me.index, amount: usd(C) }) : '') + (reserved && C - reserved > 0 ? ' ' + (isLast ? t('leftoverLast', { amount: usd(C - reserved) }) : t('leftover', { amount: usd(C - reserved) })) : '')
                        : t('summaryEmpty')}
                </p>
            </div>

            <div className="finance-stack">
            {/* 3. Collapsed by default: calendar, settings, rules */}
            <details className="card p-4 text-[13px]">
                <summary className="cursor-pointer font-semibold">{t('calendar')}</summary>
                <div className="mt-3">
                    {calendar}
                </div>
            </details>

            {/* R66: settings are changed only in Profile; the card shows the rules in force in one line */}
            <p className={cn('card flex flex-wrap items-center gap-x-2 gap-y-1 p-4 text-[13px]', rulesState === 'failed' ? 'text-down' : 'text-faint')} data-testid="rules-line" data-state={rulesState} role={rulesState === 'failed' ? 'alert' : undefined}>
                <span>
                    {rulesState === 'loading' ? t('policyLoading') : rulesState === 'failed' ? t('policyFailedRules') : t('rulesLine', {
                        symbols: basket.join(' / '),
                        orderType: t(planType === 'ladder' ? 'ruleOrder.ladder' : 'ruleOrder.single'),
                        shares: t(shareMode === 'frac' ? 'ruleShares.frac' : 'ruleShares.whole'),
                        closed: st.closed.length,
                    })}
                    {rulesState === 'policy' ? ` ${t('policyRules', { version: ruled!.version })}` : rulesState === 'default' ? ` ${t('noPolicy')}` : ''}
                    {rulesState === 'policy' && policy!.pending.length > 0 ? ` ${t('policyPending', { version: policy!.pending[0].version, date: fmt(displayDay(policy!.pending[0].effectiveAt, timeZone)) })}` : ''}
                </span>
                {rulesState === 'failed' ? <button type="button" className="btn btn-ghost h-7" onClick={loadPolicy}><RefreshCw className="size-3.5" /> {t('refresh')}</button> : null}
                <Link href="/profile?tab=plan#policy" className="underline">{t('policyEdit')}</Link>
            </p>

            <details className="card p-4 text-[13px] leading-relaxed">
                <summary className="cursor-pointer font-semibold">{t('rules')}</summary>
                <div className="mt-3 flex flex-col gap-2 text-faint">
                    {(['rule1', 'rule2', 'rule3', 'rule4', 'rule5'] as const).map((k) => <p key={k}>{k === 'rule4' ? t(k, { day: fundingDayFor(cyc?.key ?? (today ?? '').slice(0, 7), funding ?? []) }) : t(k)}</p>)}
                </div>
            </details>
            </div>
            </div>
            </>}
        </div>
    );
}
