// Investment policy versions (T11). The weekly plan's settings are saved as numbered versions, each with a reason. A
// change takes effect only after a cooling-off period, and the old rules keep applying until then. The period is
// the one in force when the change is made, so shortening it waits out the old period too. Default 7 days; 0 allowed.

export const DEFAULT_COOLING_DAYS = 7;
export const MAX_COOLING_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

import { MAX_STOCK_PLANS, validStockPlan, type StockPlan } from '@/lib/stock-plan';

export type EtfTarget = { symbol: string; weight: number }; // weight in basis points; all of them add up to 10000

export type PolicySettings = {
    symbol: string;                   // the ETF the order card opens on
    orderType: 'single' | 'ladder';
    shares: 'whole' | 'frac';
    coolingDays: number;
    singleStockLimit: number;         // share of the IBKR account one stock may reach (0.15 = 15%)
    etfTargets: EtfTarget[];          // the ETF basket and its target weights (R7): the plan buys only these
    stockPlans: StockPlan[];          // R26: one plan per stock (loss budget, buys, start week); changes cool off too
};

export type PolicyVersion = {
    version: number;
    settings: PolicySettings;
    reason: string;
    createdAt: string;   // ISO
    effectiveAt: string; // ISO
};

export const DEFAULT_SINGLE_STOCK_LIMIT = 0.15;
export const MIN_SINGLE_STOCK_LIMIT = 0.01;
export const MAX_SINGLE_STOCK_LIMIT = 0.5;
export const FULL_WEIGHT = 10_000;

export const MAX_ETFS = 10;
const SYMBOL_RE = /^[A-Z][A-Z0-9.\-]{0,9}$/;

/** The basket split evenly, in basis points; the remainder goes to the first ETFs so it adds up to 10000. */
export function equalTargets(symbols: readonly string[]): EtfTarget[] {
    const each = Math.floor(FULL_WEIGHT / symbols.length);
    const rest = FULL_WEIGHT - each * symbols.length;
    return symbols.map((symbol, i) => ({ symbol, weight: each + (i < rest ? 1 : 0) }));
}

export const DEFAULT_POLICY: PolicySettings = {
    symbol: 'QQQI', orderType: 'single', shares: 'whole', coolingDays: DEFAULT_COOLING_DAYS,
    singleStockLimit: DEFAULT_SINGLE_STOCK_LIMIT, etfTargets: [{ symbol: 'QQQI', weight: FULL_WEIGHT }], stockPlans: [],
};

/** The ETFs a policy buys: the symbols of its targets (R7). */
export const basketOf = (s: Pick<PolicySettings, 'etfTargets'>): string[] => s.etfTargets.map((x) => x.symbol);

// The five-ETF, 20%-each split that versions saved before R7 got as a placeholder. It is read as stored, never
// rewritten; Profile only suggests replacing it.
const LEGACY_PLACEHOLDER = 'DIVO:2000,JEPI:2000,JEPQ:2000,QQQI:2000,SCHD:2000';
export const isLegacyPlaceholder = (t: EtfTarget[]) => targetsKey(t) === LEGACY_PLACEHOLDER;

/** R14: true when the version in force at `now` holds the placeholder and `next` replaces it. The placeholder was
 *  never a rule the user set, so replacing it skips the cooling-off period (this once). R25: only when the save
 *  changes nothing but the basket (`etfTargets`, and `symbol`, which must be in it); a save that also changes the
 *  order type, shares, cooling-off days or single-stock limit waits out the cooling-off period as a whole. */
export function leavesPlaceholder(versions: PolicyVersion[], now: Date, next: PolicySettings): boolean {
    const current = policyAt(versions, now).current;
    if (!current || !isLegacyPlaceholder(current.settings.etfTargets) || isLegacyPlaceholder(next.etfTargets)) return false;
    return basketOnly(current.settings, next);
}

/** R25: whether `next` differs from `prev` only in the basket (etfTargets / symbol). */
export const basketOnly = (prev: PolicySettings, next: PolicySettings) =>
    policyDiff(prev, next).every((c) => c.field === 'etfTargets' || c.field === 'symbol');

/** Fills in fields an older stored version did not have (R1). History is read this way, never rewritten. */
export function withDefaults(stored: Partial<Omit<PolicySettings, 'stockPlans'>> & Pick<PolicySettings, 'symbol' | 'orderType' | 'shares' | 'coolingDays'> & { stockPlans?: unknown }): PolicySettings {
    return {
        symbol: stored.symbol,
        orderType: stored.orderType,
        shares: stored.shares,
        coolingDays: stored.coolingDays,
        singleStockLimit: typeof stored.singleStockLimit === 'number' ? stored.singleStockLimit : DEFAULT_SINGLE_STOCK_LIMIT,
        etfTargets: Array.isArray(stored.etfTargets) && stored.etfTargets.length
            ? stored.etfTargets.map((x) => ({ symbol: x.symbol, weight: x.weight }))
            : DEFAULT_POLICY.etfTargets.map((x) => ({ ...x })),
        stockPlans: Array.isArray(stored.stockPlans) ? stored.stockPlans.map(validStockPlan).filter((x): x is StockPlan => x !== null) : [],
    };
}

function checkStockPlans(raw: unknown): StockPlan[] | null {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > MAX_STOCK_PLANS) return null;
    const out: StockPlan[] = [];
    for (const x of raw) {
        const p = validStockPlan(x);
        if (!p || out.some((o) => o.symbol === p.symbol)) return null;
        out.push(p);
    }
    return out.sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export type PolicyError = 'reason' | 'symbol' | 'orderType' | 'shares' | 'coolingDays' | 'singleStockLimit' | 'etfTargets' | 'stockPlans' | 'unchanged';

function checkTargets(raw: unknown): EtfTarget[] | null {
    if (!Array.isArray(raw) || !raw.length || raw.length > MAX_ETFS) return null;
    const seen = new Set<string>();
    const out: EtfTarget[] = [];
    for (const x of raw) {
        const symbol = String((x as EtfTarget)?.symbol ?? '').trim().toUpperCase();
        const weight = Number((x as EtfTarget)?.weight);
        if (!SYMBOL_RE.test(symbol) || seen.has(symbol)) return null;
        if (!Number.isInteger(weight) || weight < 0 || weight > FULL_WEIGHT) return null;
        seen.add(symbol);
        out.push({ symbol, weight });
    }
    if (out.reduce((s, x) => s + x.weight, 0) !== FULL_WEIGHT) return null;
    return out;
}

export function validatePolicy(input: Partial<PolicySettings>, reason: string): { ok: true; settings: PolicySettings; reason: string } | { ok: false; error: PolicyError } {
    const why = String(reason ?? '').trim();
    if (why.length < 3 || why.length > 1000) return { ok: false, error: 'reason' };
    const symbol = String(input.symbol ?? '').trim().toUpperCase();
    if (input.orderType !== 'single' && input.orderType !== 'ladder') return { ok: false, error: 'orderType' };
    if (input.shares !== 'whole' && input.shares !== 'frac') return { ok: false, error: 'shares' };
    const days = Number(input.coolingDays);
    if (!Number.isInteger(days) || days < 0 || days > MAX_COOLING_DAYS) return { ok: false, error: 'coolingDays' };
    const limit = Number(input.singleStockLimit);
    if (!Number.isFinite(limit) || limit < MIN_SINGLE_STOCK_LIMIT || limit > MAX_SINGLE_STOCK_LIMIT) return { ok: false, error: 'singleStockLimit' };
    const etfTargets = checkTargets(input.etfTargets);
    if (!etfTargets) return { ok: false, error: 'etfTargets' };
    if (!etfTargets.some((x) => x.symbol === symbol)) return { ok: false, error: 'symbol' };
    const stockPlans = checkStockPlans(input.stockPlans);
    // A stock plan is for a stock: never one of the basket ETFs
    if (!stockPlans || stockPlans.some((p) => etfTargets.some((x) => x.symbol === p.symbol))) return { ok: false, error: 'stockPlans' };
    return {
        ok: true,
        settings: { symbol, orderType: input.orderType, shares: input.shares, coolingDays: days, singleStockLimit: Math.round(limit * 10_000) / 10_000, etfTargets, stockPlans },
        reason: why,
    };
}

function targetsKey(t: EtfTarget[]) {
    return [...t].sort((a, b) => a.symbol.localeCompare(b.symbol)).map((x) => `${x.symbol}:${x.weight}`).join(',');
}

export const samePolicy = (a: PolicySettings, b: PolicySettings) => policyDiff(a, b).length === 0;

export type PolicyField = 'symbol' | 'orderType' | 'shares' | 'coolingDays' | 'singleStockLimit' | 'etfTargets' | 'stockPlans';
export type PolicyChange =
    | { field: Exclude<PolicyField, 'etfTargets' | 'stockPlans'>; from: string | number; to: string | number }
    | { field: 'etfTargets'; changes: { symbol: string; from: number; to: number }[] }
    | { field: 'stockPlans'; changes: { symbol: string; from: StockPlan | null; to: StockPlan | null }[] };

const planKey = (p: StockPlan | null | undefined) => (p ? `${p.lossBudgetCents}:${p.totalBuys}:${p.startWeek}` : '');

/** What changed from one version to the next, field by field (for the review page). */
export function policyDiff(prev: PolicySettings, next: PolicySettings): PolicyChange[] {
    const out: PolicyChange[] = [];
    for (const field of ['symbol', 'orderType', 'shares', 'coolingDays', 'singleStockLimit'] as const) {
        if (prev[field] !== next[field]) out.push({ field, from: prev[field], to: next[field] });
    }
    if (targetsKey(prev.etfTargets) !== targetsKey(next.etfTargets)) {
        const symbols = [...new Set([...prev.etfTargets, ...next.etfTargets].map((x) => x.symbol))];
        const w = (list: EtfTarget[], s: string) => list.find((x) => x.symbol === s)?.weight ?? 0;
        out.push({
            field: 'etfTargets',
            changes: symbols.map((symbol) => ({ symbol, from: w(prev.etfTargets, symbol), to: w(next.etfTargets, symbol) })).filter((c) => c.from !== c.to),
        });
    }
    const prevPlans = prev.stockPlans ?? [];
    const nextPlans = next.stockPlans ?? [];
    const planSymbols = [...new Set([...prevPlans, ...nextPlans].map((p) => p.symbol))].sort();
    const planChanges = planSymbols
        .map((symbol) => ({ symbol, from: prevPlans.find((p) => p.symbol === symbol) ?? null, to: nextPlans.find((p) => p.symbol === symbol) ?? null }))
        .filter((c) => planKey(c.from) !== planKey(c.to));
    if (planChanges.length) out.push({ field: 'stockPlans', changes: planChanges });
    return out;
}

/** The settings that apply now: the version in force, else the defaults. */
export const settingsInForce = (current: PolicyVersion | null): PolicySettings => current?.settings ?? DEFAULT_POLICY;

export type Allocation = { symbol: string; targetWeight: number; valueCents: number; currentWeight: number | null; gap: number | null };

/**
 * Current weights against the targets, most underweight first. `values`: market value per ETF in cents. gap = target −
 * current (fractions); positive means underweight. With nothing held, every gap is null and the order is the targets'.
 */
export function allocationVsTargets(targets: EtfTarget[], values: Record<string, number>): Allocation[] {
    const total = targets.reduce((s, x) => s + Math.max(0, values[x.symbol] ?? 0), 0);
    const rows = targets.map((x) => {
        const valueCents = Math.max(0, values[x.symbol] ?? 0);
        const currentWeight = total > 0 ? valueCents / total : null;
        const targetWeight = x.weight / FULL_WEIGHT;
        return { symbol: x.symbol, targetWeight, valueCents, currentWeight, gap: currentWeight === null ? null : targetWeight - currentWeight };
    });
    return rows.sort((a, b) => (b.gap ?? 0) - (a.gap ?? 0) || b.targetWeight - a.targetWeight);
}

// A held fund without a price makes the denominator unknown for every weight.
// A genuinely unowned fund still has zero value.
export function allocationForPositions(targets: EtfTarget[], positions: readonly {
    symbol: string; qty: number; marketValueCents: number | null;
}[]) {
    const held = positions.filter(p => p.qty > 0 && targets.some(t => t.symbol === p.symbol));
    const missing = held.filter(p => p.marketValueCents == null || !Number.isFinite(p.marketValueCents))
        .map(p => p.symbol).sort();
    if (missing.length) return { missing, rows: [] };
    return { missing, rows: allocationVsTargets(targets, Object.fromEntries(held.map(p => [p.symbol, p.marketValueCents!]))) };
}

/**
 * The version in force at `now` and the changes still cooling off. The newest version (highest number) whose
 * effectiveAt has passed is in force. A change made later can come due earlier than one made before it (the cooling
 * period of the version in force may have shortened in between); the later decision wins, and an older change still
 * cooling off is then superseded: it never takes effect and is not listed as pending.
 */
export function policyAt(versions: PolicyVersion[], now: Date): { current: PolicyVersion | null; pending: PolicyVersion[] } {
    const sorted = [...versions].sort((a, b) => a.version - b.version);
    const t = now.getTime();
    let current: PolicyVersion | null = null;
    for (const v of sorted) if (Date.parse(v.effectiveAt) <= t) current = v;
    const pending = sorted.filter((v) => Date.parse(v.effectiveAt) > t && (!current || v.version > current.version));
    return { current, pending };
}

export type EtfCheck = { ok: true; symbol: string } | { ok: false; symbol: string; error: 'notEtf' | 'noBars' | 'rateLimited' };

/** Whether a symbol may join the basket: a US exchange-traded product with daily bars (R7). */
export async function checkBasketSymbol(raw: string, deps: { isEtp(symbol: string): Promise<boolean>; hasBars(symbol: string): Promise<boolean> }): Promise<EtfCheck> {
    const symbol = String(raw ?? '').trim().toUpperCase();
    if (!SYMBOL_RE.test(symbol) || !(await deps.isEtp(symbol))) return { ok: false, symbol, error: 'notEtf' };
    if (!(await deps.hasBars(symbol))) return { ok: false, symbol, error: 'noBars' };
    return { ok: true, symbol };
}

/** ETFs in `next` that no saved version (nor the default) has named: only these are checked again. */
export function newBasketSymbols(versions: PolicyVersion[], next: PolicySettings): string[] {
    const known = new Set([...basketOf(DEFAULT_POLICY), ...versions.flatMap((v) => basketOf(v.settings))]);
    return basketOf(next).filter((s) => !known.has(s));
}

/** R26: the stock plan in force for `symbol` at `now`, or null. */
export const stockPlanAt = (versions: PolicyVersion[], now: Date, symbol: string): StockPlan | null =>
    settingsInForce(policyAt(versions, now).current).stockPlans.find((p) => p.symbol === symbol) ?? null;

/** The ETF basket in force at `at`: what the plan bought then (the off-plan check of a past fill uses this). */
export const basketAt = (versions: PolicyVersion[], at: Date): string[] => basketOf(settingsInForce(policyAt(versions, at).current));

/** When a change made at `now` takes effect: after the cooling-off period of the policy in force. The very first
 *  version takes effect at once, since there are no old rules to keep. */
export function effectiveAtFor(versions: PolicyVersion[], now: Date, next?: PolicySettings): Date {
    if (!versions.length) return now;
    if (next && leavesPlaceholder(versions, now, next)) return now;
    const { current } = policyAt(versions, now);
    const days = current?.settings.coolingDays ?? DEFAULT_COOLING_DAYS;
    return new Date(now.getTime() + days * DAY_MS);
}

/**
 * The ETF the order card opens on (R7). With several ETFs and something held, the most underweight one against the
 * targets in force; with one ETF, or nothing held yet, the policy's symbol. The user can still switch by hand.
 */
export function defaultSymbol(settings: PolicySettings, rows: Allocation[]): string {
    // R14: the placeholder is read as one ETF, so it can't pick JEPQ or DIVO just because only QQQI is held
    if (isLegacyPlaceholder(settings.etfTargets)) return settings.symbol || DEFAULT_POLICY.symbol;
    const basket = basketOf(settings);
    if (basket.length > 1 && rows.some((r) => r.currentWeight !== null)) {
        const top = rows.find((r) => basket.includes(r.symbol));
        if (top) return top.symbol;
    }
    return basket.includes(settings.symbol) ? settings.symbol : basket[0];
}

/** The "most underweight" line on the order card: only with several ETFs, and only for one below its target. */
export function underweightHint(settings: PolicySettings, rows: Allocation[]): Allocation | null {
    if (isLegacyPlaceholder(settings.etfTargets)) return null;
    const basket = basketOf(settings);
    if (basket.length < 2) return null;
    return rows.find((r) => basket.includes(r.symbol) && r.gap !== null && r.gap > 0) ?? null;
}
