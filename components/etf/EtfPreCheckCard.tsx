'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import InfoTip, { TipText } from '@/components/ui/info-tip';
import type { DrawdownRows, EtfPreCheck } from '@/lib/etf-check';
import { getEtfPreCheck } from '@/lib/background/client';

const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? '—' : `${x.toFixed(d)}%`);
const signed = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? '—' : `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}%`);
const usd = (x: number | null, d = 4) => (x === null ? '—' : `$${x.toFixed(d)}`);
const big = (x: number | null) => (x === null ? '—' : x >= 1e9 ? `$${(x / 1e9).toFixed(2)}B` : `$${(x / 1e6).toFixed(0)}M`);

// R57: the facts to read before an ETF joins the basket. No score, no rating, no "buy" or "don't"; saving is never
// blocked and the cooling-off period is unchanged. Numbers: lib/etf-check.ts.
// Backlog 2026-12-16: shown as pictures: overlap bars against each basket ETF, the after-tax fall from the high of the
// new ETF and the reference over the same days, 24 months of distributions as columns, and where the expense ratio and
// the size sit on a scale. An ETF without holdings data (VGLT and other bond funds) says so in the overlap block and
// still shows the other three. A check saved before batch 12 has no lines: it falls back to the numbers.
const UW = { w: 520, h: 150, l: 40, r: 8, t: 8, b: 20 };

function Underwater({ rows, symbol, reference, label }: { rows: NonNullable<EtfPreCheck['underwater']>; symbol: string; reference: string | null; label: string }) {
    const lo = Math.min(-1, ...rows.map((r) => Math.min(r.dd, r.ref ?? 0)));
    const x = (k: number) => UW.l + (k / Math.max(1, rows.length - 1)) * (UW.w - UW.l - UW.r);
    const y = (v: number) => UW.t + (v / lo) * (UW.h - UW.t - UW.b);
    const area = `M${x(0)},${y(0)}${rows.map((r, k) => `L${x(k).toFixed(1)},${y(r.dd).toFixed(1)}`).join('')}L${x(rows.length - 1)},${y(0)}Z`;
    const refPts = rows.map((r, k) => (r.ref === null ? null : `${x(k).toFixed(1)},${y(r.ref).toFixed(1)}`)).filter(Boolean);
    const ticks = [0, lo / 2, lo].map((v) => Math.round(v));
    return (
        <svg viewBox={`0 0 ${UW.w} ${UW.h}`} className="h-auto w-full" role="img" aria-label={label} data-underwater>
            {ticks.map((v) => (
                <g key={v}>
                    <line x1={UW.l} x2={UW.w - UW.r} y1={y(v)} y2={y(v)} stroke="var(--line)" />
                    <text x={UW.l - 5} y={y(v) + 4} textAnchor="end" fontSize="10.5" fill="var(--faint)">{v}%</text>
                </g>
            ))}
            <path d={area} fill="color-mix(in oklch, var(--down) 35%, transparent)" stroke="var(--down)" strokeWidth={1.2} />
            {reference && refPts.length > 1 && <polyline points={refPts.join(' ')} fill="none" stroke="var(--faint)" strokeWidth={1.3} strokeDasharray="4 3" />}
            <text x={UW.l} y={UW.h - 5} fontSize="10.5" fill="var(--faint)">{rows[0].date.slice(0, 7)}</text>
            <text x={UW.w - UW.r} y={UW.h - 5} textAnchor="end" fontSize="10.5" fill="var(--faint)">{rows.at(-1)!.date.slice(0, 7)}</text>
            <title>{symbol}{reference ? ` / ${reference}` : ''}</title>
        </svg>
    );
}

/** A marker on a scale: `at` in 0..1, with the scale's end labels. */
function Meter({ at, left, right, value, testId }: { at: number | null; left: string; right: string; value: string; testId: string }) {
    const p = at === null ? null : Math.max(0, Math.min(1, at)) * 100;
    return (
        <div className="flex flex-col gap-1" data-cost-meter={testId}>
            <div className="relative h-2 rounded-full" style={{ background: 'linear-gradient(90deg, color-mix(in oklch, var(--up) 55%, transparent), color-mix(in oklch, var(--warn) 55%, transparent), color-mix(in oklch, var(--down) 55%, transparent))' }}>
                {p !== null && <span className="absolute -top-1 h-4 w-1 rounded-sm bg-foreground" style={{ insetInlineStart: `calc(${p}% - 2px)` }} />}
            </div>
            <div className="flex justify-between text-[10.5px] text-faint"><span>{left}</span><b className="text-[12px] text-foreground">{value}</b><span>{right}</span></div>
        </div>
    );
}

export function EtfPreCheckView({ check }: { check: EtfPreCheck }) {
    const t = useTranslations('EtfPreCheck');
    const d = check.distributions;
    const months = check.distMonths ?? [];
    const maxDist = Math.max(0, ...months.map((m) => m.amount));
    const ddScale = Math.max(1, ...[check.drawdown, check.referenceDrawdown].flatMap((r) => [r?.lastYear?.maxDrawdownPct ?? 0, r?.all?.maxDrawdownPct ?? 0]).map(Math.abs));
    const ddBar = (label: string, rows: DrawdownRows | null, color: string) => rows && (
        <div className="grid grid-cols-[88px_minmax(0,1fr)_minmax(0,1fr)] items-center gap-2" key={label}>
            <span className="truncate font-semibold">{label}</span>
            {[rows.lastYear?.maxDrawdownPct ?? null, rows.all?.maxDrawdownPct ?? null].map((v, i) => (
                <span key={i} className="flex items-center gap-1.5">
                    <span className="relative h-2.5 flex-1 rounded-sm bg-hover"><span className="absolute inset-y-0 start-0 rounded-sm" style={{ width: `${(Math.abs(v ?? 0) / ddScale) * 100}%`, background: color }} /></span>
                    <span className="num w-12 text-end text-[12px]">{signed(v)}</span>
                </span>
            ))}
        </div>
    );
    return (
        <div className="flex flex-col gap-4 text-[13px] tabular-nums" data-etf-precheck={check.symbol}>
            <div className="flex items-center gap-1.5 font-semibold">
                {t('title', { symbol: check.symbol })}
                <InfoTip label={t('title', { symbol: check.symbol })} guide="etf-precheck">
                    <TipText>{t('info')}</TipText>
                    <TipText>{t('infoData', { rate: Math.round(check.withholding * 100) })}</TipText>
                </InfoTip>
            </div>
            <p className="text-[12px] text-faint">{t('factsOnly')}</p>

            <div className="grid gap-4 lg:grid-cols-2">
                <section data-precheck="overlap" className="flex flex-col gap-2">
                    <h4 className="text-[12px] font-semibold text-faint">{t('overlapTitle')}</h4>
                    {!check.overlap ? (
                        <p className="rounded-md border border-dashed border-line-strong p-3 text-faint" data-no-holdings>{t('noHoldingsPicture', { symbol: check.symbol })}</p>
                    ) : (
                        <>
                            {check.overlap.map((o) => (
                                <div key={o.symbol} className="grid grid-cols-[88px_minmax(0,1fr)_52px] items-center gap-2" data-overlap-bar={o.symbol}>
                                    <span className="truncate">{t('overlapWithShort', { symbol: o.symbol })}</span>
                                    <span className="relative h-3 rounded-sm bg-hover">{o.overlapPct !== null && <span className="absolute inset-y-0 start-0 rounded-sm" style={{ width: `${Math.min(100, o.overlapPct)}%`, background: 'var(--brand)' }} />}</span>
                                    <span className="num text-end">{o.overlapPct === null ? '—' : pct(o.overlapPct)}</span>
                                </div>
                            ))}
                            <p className="text-[11px] text-faint">{t('overlapScale')}</p>
                            {check.common.length > 0 && (
                                <div className="flex flex-col gap-1" data-common>
                                    <p className="text-[12px] text-faint">{t('commonList')}</p>
                                    {check.common.map((c) => {
                                        const top = Math.max(...check.common.map((x) => Math.max(x.newWeight, x.basketWeight)), 1);
                                        return (
                                            <div key={c.key} className="grid grid-cols-[64px_minmax(0,1fr)_44px] items-center gap-2 text-[12px]" title={`${c.name} · ${check.symbol} ${pct(c.newWeight, 2)} · ${c.with} ${pct(c.basketWeight, 2)}`}>
                                                <span className="truncate">{c.symbol ?? c.name}</span>
                                                <span className="flex flex-col gap-0.5">
                                                    <span className="h-1.5 rounded-sm" style={{ width: `${(c.newWeight / top) * 100}%`, background: 'var(--brand)' }} />
                                                    <span className="h-1.5 rounded-sm" style={{ width: `${(c.basketWeight / top) * 100}%`, background: 'oklch(0.74 0.12 250)' }} />
                                                </span>
                                                <span className="num text-end">{pct(c.common, 2)}</span>
                                            </div>
                                        );
                                    })}
                                    <p className="flex gap-3 text-[11px] text-faint">
                                        <span><i className="me-1 inline-block h-1.5 w-3 rounded-sm align-middle" style={{ background: 'var(--brand)' }} />{check.symbol}</span>
                                        <span><i className="me-1 inline-block h-1.5 w-3 rounded-sm align-middle" style={{ background: 'oklch(0.74 0.12 250)' }} />{t('basketWeight')}</span>
                                        <span>{t('commonKey')}</span>
                                    </p>
                                </div>
                            )}
                        </>
                    )}
                </section>

                <section data-precheck="drawdown" className="flex flex-col gap-2">
                    <h4 className="text-[12px] font-semibold text-faint">{t('drawdownTitleTax', { rate: Math.round(check.withholding * 100) })}</h4>
                    {!check.drawdown ? <p className="text-faint">{t('noBars')}</p> : (
                        <>
                            {check.underwater && check.underwater.length > 1 && <Underwater rows={check.underwater} symbol={check.symbol} reference={check.reference} label={t('underwaterLabel', { symbol: check.symbol })} />}
                            {check.underwater && check.underwater.length > 1 && (
                                <p className="flex gap-3 text-[11px] text-faint">
                                    <span><i className="me-1 inline-block h-2 w-3 rounded-sm align-middle" style={{ background: 'color-mix(in oklch, var(--down) 45%, transparent)' }} />{check.symbol}</span>
                                    {check.reference && <span><i className="me-1 inline-block w-3 border-t border-dashed border-faint align-middle" />{t('sameWindow', { symbol: check.reference })}</span>}
                                </p>
                            )}
                            <div className="grid grid-cols-[88px_minmax(0,1fr)_minmax(0,1fr)] gap-2 text-[11.5px] text-faint"><span /><span>{t('lastYear')}</span><span>{t('allHistory')}</span></div>
                            {ddBar(check.symbol, check.drawdown, 'var(--down)')}
                            {check.reference && ddBar(t('sameWindowShort', { symbol: check.reference }), check.referenceDrawdown, 'var(--faint)')}
                            <p className="text-[12px] text-faint">
                                {t('longest')}：{check.drawdown.all ? t(check.drawdown.all.longestRecovered ? 'days' : 'daysOngoing', { days: check.drawdown.all.longestDays }) : '—'}
                                {check.drawdown.short && check.drawdown.all && ` · ${t('shortHistory', { years: check.drawdown.all.years.toFixed(1) })}`}
                            </p>
                        </>
                    )}
                </section>

                <section data-precheck="distributions" className="flex flex-col gap-2">
                    <h4 className="text-[12px] font-semibold text-faint">{t('distTitle')}</h4>
                    {!d || d.payments === 0 ? <p className="text-faint">{t('noDist')}</p> : (
                        <>
                            {months.length > 0 && (
                                <div className="flex flex-col gap-1" data-dist-bars>
                                    <div className="flex h-24 items-end gap-[3px]">
                                        {months.map((m) => (
                                            <span key={m.month} title={`${m.month} · ${usd(m.amount)}`} className="flex-1 rounded-t-[2px]"
                                                style={m.amount > 0 ? { height: `${Math.max(4, (m.amount / (maxDist || 1)) * 100)}%`, background: 'oklch(0.74 0.12 250)' } : { height: 2, background: 'var(--line-strong)' }} />
                                        ))}
                                    </div>
                                    <div className="flex justify-between text-[10.5px] text-faint"><span>{months[0].month}</span><span>{months.at(-1)!.month}</span></div>
                                </div>
                            )}
                            <p>{t('distLine', { paid: d.paidMonths, months: d.months, frequency: t(`frequency.${d.frequency}`), min: usd(d.min), max: usd(d.max), median: usd(d.median) })}</p>
                            <div className="flex flex-col gap-1 text-[12px]" data-dist-yoy>
                                {[[t('last12'), d.last12], [t('prev12'), d.prev12]].map(([label, v]) => (
                                    <div key={label as string} className="grid grid-cols-[88px_minmax(0,1fr)_64px] items-center gap-2">
                                        <span className="text-faint">{label}</span>
                                        <span className="relative h-2 rounded-sm bg-hover"><span className="absolute inset-y-0 start-0 rounded-sm" style={{ width: `${(Number(v) / Math.max(d.last12, d.prev12, 1e-9)) * 100}%`, background: 'oklch(0.74 0.12 250)' }} /></span>
                                        <span className="num text-end">{usd(Number(v), 2)}</span>
                                    </div>
                                ))}
                                <p className="text-faint">{t('distLine3', { cv: d.cv === null ? '—' : d.cv.toFixed(2), yoy: signed(d.yoyPct) })}</p>
                            </div>
                        </>
                    )}
                </section>

                <section data-precheck="cost" className="flex flex-col gap-3">
                    <h4 className="text-[12px] font-semibold text-faint">{t('costTitle')}</h4>
                    <Meter testId="expense" at={check.expenseRatio === null ? null : check.expenseRatio / 1} left="0%" right="≥1%" value={t('expenseValue', { value: check.expenseRatio === null ? '—' : `${check.expenseRatio.toFixed(2)}%` })} />
                    <Meter testId="assets" at={check.netAssets === null || check.netAssets <= 0 ? null : 1 - (Math.log10(check.netAssets) - 7) / 4} left="$100B" right="$10M" value={t('assetsValue', { value: big(check.netAssets) })} />
                    <p className="text-[11px] text-faint">{t('costScale')}</p>
                </section>
            </div>
            {check.asOf && <p className="text-[11.5px] text-faint">{t('asOf', { date: check.asOf })}</p>}
        </div>
    );
}

/** Loads the check on the client (Profile's policy form, before saving). */
export default function EtfPreCheckCard({ symbol, initial = null }: { symbol: string; initial?: EtfPreCheck | null }) {
    const t = useTranslations('EtfPreCheck');
    const [check, setCheck] = useState<EtfPreCheck | null | 'loading' | 'failed'>(initial ?? 'loading');
    useEffect(() => {
        if (initial) return;
        let live = true;
        getEtfPreCheck(symbol).then((c) => live && setCheck(c ?? 'failed')).catch(() => live && setCheck('failed'));
        return () => { live = false; };
    }, [symbol, initial]);
    return (
        <div className="rounded-md border border-line p-3">
            {check === 'loading' ? <p className="text-faint">{t('loading', { symbol })}</p>
                : check === 'failed' || !check ? <p className="text-faint">{t('failed', { symbol })}</p>
                    : <EtfPreCheckView check={check} />}
        </div>
    );
}

/** A folded card that loads only when opened (a non-basket ETF's stock page, watch view). */
export function EtfPreCheckDetails({ symbol }: { symbol: string }) {
    const t = useTranslations('EtfPreCheck');
    const [open, setOpen] = useState(false);
    return (
        <details className="card p-3.5" data-etf-precheck-details onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
            <summary className="cursor-pointer text-[13px] font-semibold">{t('summary', { symbol })}</summary>
            {open && <div className="mt-3"><EtfPreCheckCard symbol={symbol} /></div>}
        </details>
    );
}
