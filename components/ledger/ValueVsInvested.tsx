'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatCents } from '@/lib/ledger/money';

type Point = { d: string; v: number; i: number };

const W = 560;
const H = 220;
const PAD = { l: 44, r: 96, t: 14, b: 26 };

const short = (cents: number) => {
    const d = cents / 100;
    return Math.abs(d) >= 1000 ? `$${(d / 1000).toFixed(d >= 10_000 ? 0 : 1)}k` : `$${Math.round(d)}`;
};

// Market value against money put in (backlog mockup v3): the value line, the money-in steps (dashed), and the gap
// filled red where the value is under the money in. "3 months · All" picks the window in the browser.
export default function ValueVsInvested({ points }: { points: Point[] }) {
    const t = useTranslations('LedgerPage.dash');
    const [range, setRange] = useState<'1m' | '3m' | 'all'>('3m');
    const [hover, setHover] = useState<number | null>(null);
    const shown = useMemo(() => {
        if (range === 'all' || !points.length) return points;
        const last = points.at(-1)!.d;
        const from = new Date(Date.parse(`${last}T00:00:00Z`) - (range === '1m' ? 31 : 92) * 86_400_000).toISOString().slice(0, 10);
        return points.filter((p) => p.d >= from);
    }, [points, range]);

    if (shown.length < 2) return <p className="p-4 text-[13px] text-faint">{t('historyNone')}</p>;
    const lo = Math.min(0, ...shown.map((p) => Math.min(p.v, p.i)));
    const hi = Math.max(1, ...shown.map((p) => Math.max(p.v, p.i)));
    const x = (k: number) => PAD.l + (k / (shown.length - 1)) * (W - PAD.l - PAD.r);
    const y = (c: number) => PAD.t + (1 - (c - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
    const line = (f: (p: Point) => number) => shown.map((p, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(f(p)).toFixed(1)}`).join('');
    // the money-in line is a step: it changes on the day of a deposit
    const steps = shown.map((p, k) => (k ? `H${x(k).toFixed(1)}V${y(p.i).toFixed(1)}` : `M${x(0).toFixed(1)},${y(p.i).toFixed(1)}`)).join('');
    // red where value < money in: one polygon per run under water
    const under: string[] = [];
    let run: number[] = [];
    const flush = () => {
        if (run.length > 1) under.push(`M${run.map((k) => `${x(k).toFixed(1)},${y(shown[k].v).toFixed(1)}`).join('L')}L${[...run].reverse().map((k) => `${x(k).toFixed(1)},${y(shown[k].i).toFixed(1)}`).join('L')}Z`);
        run = [];
    };
    shown.forEach((p, k) => (p.v < p.i ? run.push(k) : flush()));
    flush();
    const ticks = Array.from({ length: 4 }, (_, k) => lo + ((hi - lo) * (k + 1)) / 4);
    const last = shown.at(-1)!;
    const h = hover === null ? null : shown[hover];
    const monthLabel = (d: string) => t('month', { m: Number(d.slice(5, 7)) });

    return (
        <div className="flex flex-col gap-2" data-value-vs-invested>
            <div className="flex justify-end gap-1 text-[12px]">
                {(['1m', '3m', 'all'] as const).map((r) => (
                    <button key={r} type="button" onClick={() => { setRange(r); setHover(null); }} aria-pressed={range === r}
                        className={`rounded px-2 py-0.5 ${range === r ? 'bg-hover font-semibold text-foreground' : 'text-faint'}`}>{t(`range.${r}`)}</button>
                ))}
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={t('historyTitle')}
                onPointerLeave={() => setHover(null)}
                onPointerMove={(e) => {
                    const box = e.currentTarget.getBoundingClientRect();
                    const px = ((e.clientX - box.left) / box.width) * W;
                    const k = Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * (shown.length - 1));
                    setHover(Math.max(0, Math.min(shown.length - 1, k)));
                }}>
                {ticks.map((v) => (
                    <g key={v}>
                        <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} stroke="var(--line)" />
                        <text x={PAD.l - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--faint)">{short(v)}</text>
                    </g>
                ))}
                {under.map((d) => <path key={d} d={d} fill="color-mix(in oklch, var(--down) 35%, transparent)" />)}
                <path d={steps} fill="none" stroke="var(--faint)" strokeWidth={1.5} strokeDasharray="4 3" />
                <path d={line((p) => p.v)} fill="none" stroke="var(--brand)" strokeWidth={2} strokeLinejoin="round" />
                <circle cx={x(shown.length - 1)} cy={y(last.v)} r={3.5} fill="var(--brand)" />
                <text x={W - PAD.r + 8} y={y(last.i) - 4} fontSize="11.5" fill="var(--faint)">{t('investedEnd', { amount: short(last.i) })}</text>
                <text x={W - PAD.r + 8} y={y(last.v) + (Math.abs(y(last.v) - y(last.i)) < 14 ? 14 : 4)} fontSize="11.5" fill="var(--brand)">{t('valueEnd', { amount: short(last.v) })}</text>
                <text x={PAD.l} y={H - 6} fontSize="11" fill="var(--faint)">{monthLabel(shown[0].d)}</text>
                <text x={W - PAD.r} y={H - 6} textAnchor="end" fontSize="11" fill="var(--faint)">{monthLabel(last.d)}</text>
                {h && hover !== null && (
                    <g pointerEvents="none">
                        <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} stroke="var(--line-strong)" />
                        <circle cx={x(hover)} cy={y(h.v)} r={3} fill="var(--brand)" />
                    </g>
                )}
            </svg>
            <p className="num min-h-[1.25rem] text-[12px] text-faint" aria-live="polite">
                {h ? t('hover', { date: h.d, value: formatCents(h.v), invested: formatCents(h.i), diff: `${h.v - h.i >= 0 ? '+' : ''}${formatCents(h.v - h.i)}` }) : ''}
            </p>
        </div>
    );
}
