// Small SVG pictures for the /ledger dashboard (mockup v3, 2026-12-17). No library, no hooks: they render on the server
// and scale with their box. Each takes plain numbers; colours come from CSS variables or the Portfolio palette.

const UP = 'var(--up)';
const DOWN = 'var(--down)';

/** A line of the last ~30 days. Flat or empty draws nothing. */
export function Sparkline({ values, color = 'var(--brand)', width = 120, height = 28, className, label }: { values: readonly number[]; color?: string; width?: number; height?: number; className?: string; label?: string }) {
    if (values.length < 2) return <svg width={width} height={height} className={className} aria-hidden="true" />;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const pts = values.map((v, i) => `${((i / (values.length - 1)) * (width - 2) + 1).toFixed(1)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(1)}`).join(' ');
    return (
        <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className={className} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} data-sparkline>
            <polyline points={pts} fill="none" stroke={color} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
        </svg>
    );
}

/** A ring split into segments; the centre holds a short label and a number. */
export function Donut({ segments, size = 150, thickness = 22, center, caption }: { segments: readonly { cents: number; color: string; key: string }[]; size?: number; thickness?: number; center: string; caption: string }) {
    const r = (size - thickness) / 2;
    const c = 2 * Math.PI * r;
    const total = segments.reduce((s, x) => s + Math.max(0, x.cents), 0);
    let at = 0;
    return (
        <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} className="shrink-0" role="img" aria-label={`${caption} ${center}`} data-donut>
            <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={thickness} />
            {total > 0 && segments.map((s) => {
                const len = (Math.max(0, s.cents) / total) * c;
                const gap = segments.length > 1 && len > 3 ? 1.5 : 0;
                const el = (
                    <circle key={s.key} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color} strokeWidth={thickness}
                        strokeDasharray={`${Math.max(0, len - gap)} ${c}`} strokeDashoffset={-at} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
                );
                at += len;
                return el;
            })}
            <text x="50%" y="44%" textAnchor="middle" fontSize="11" fill="var(--faint)">{caption}</text>
            <text x="50%" y="60%" textAnchor="middle" fontSize="22" fontWeight="700" fill="currentColor">{center}</text>
        </svg>
    );
}

/** A progress ring: `part` of `whole`, the fraction in the middle. */
export function Ring({ part, whole, color, size = 78, label }: { part: number; whole: number; color: string; size?: number; label: string }) {
    const t = 8;
    const r = (size - t) / 2;
    const c = 2 * Math.PI * r;
    const frac = whole > 0 ? part / whole : 0;
    return (
        <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={label} data-ring>
            <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={t} />
            {whole > 0 && part > 0 && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={t} strokeLinecap="round" strokeDasharray={`${frac * c} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />}
            <text x="50%" y="56%" textAnchor="middle" fontSize="15" fontWeight="700" fill="currentColor">{whole > 0 ? `${part}/${whole}` : '—'}</text>
        </svg>
    );
}

/** Cost against market value on one scale (`max` = the largest of the rows): the value bar, the part under cost in
 *  red, and a tick at cost. */
export function CostValueBar({ costCents, valueCents, max, color }: { costCents: number; valueCents: number | null; max: number; color: string }) {
    const w = (x: number) => `${Math.max(0, Math.min(100, (x / (max || 1)) * 100))}%`;
    // G6 D1: no price is unknown, not zero — no value bar and no full-width "below cost" segment
    if (valueCents === null) return (
        <div className="relative h-3.5 w-full" data-cost-bar>
            <div className="absolute inset-y-0 start-0 w-full rounded-sm border border-dashed border-line-strong" />
            <div className="absolute -inset-y-0.5 w-0.5 bg-foreground" style={{ insetInlineStart: `calc(${w(costCents)} - 1px)` }} />
        </div>
    );
    const v = valueCents;
    return (
        <div className="relative h-3.5 w-full" data-cost-bar>
            <div className="absolute inset-y-0 start-0 rounded-sm" style={{ width: w(v), background: color }} />
            {costCents > v && <div className="absolute inset-y-0 rounded-e-sm" style={{ insetInlineStart: w(v), width: w(costCents - v), background: 'color-mix(in oklch, var(--down) 45%, transparent)' }} />}
            <div className="absolute -inset-y-0.5 w-0.5 bg-foreground" style={{ insetInlineStart: `calc(${w(costCents)} - 1px)` }} />
        </div>
    );
}

/** A return bar around a middle line at 0, full width = ±`scale` percent (clipped there). */
export function ReturnBar({ pct, scale = 15 }: { pct: number | null; scale?: number }) {
    const x = pct === null ? 0 : Math.max(-scale, Math.min(scale, pct));
    const half = (Math.abs(x) / scale) * 50;
    return (
        <div className="relative h-2.5 w-full" data-return-bar>
            <div className="absolute inset-y-0 rounded-sm" style={x >= 0 ? { insetInlineStart: '50%', width: `${half}%`, background: UP } : { insetInlineEnd: '50%', width: `${half}%`, background: DOWN }} />
            <div className="absolute -inset-y-1 start-1/2 w-px bg-line-strong" />
        </div>
    );
}

/** Bars around a zero line: `up` above, `down` below, one pair per label. */
export function UpDownBars({ rows, upColor, downColor, height = 150 }: { rows: readonly { label: string; up: number; down: number; title: string }[]; upColor: string; downColor: string; height?: number }) {
    const max = Math.max(1, ...rows.map((r) => Math.max(r.up, 0)));
    const maxDown = Math.max(1, ...rows.map((r) => Math.max(r.down, 0)));
    const upH = (height * max) / (max + maxDown);
    const unit = (height - 4) / (max + maxDown);
    return (
        <div className="flex flex-col gap-1" data-updown>
            <div className="relative flex items-stretch gap-2" style={{ height }}>
                <div className="absolute inset-x-0 h-px bg-line-strong" style={{ top: upH }} />
                {rows.map((r) => (
                    <div key={r.label} className="relative flex-1" title={r.title}>
                        {r.up > 0 && <div className="absolute inset-x-[18%] rounded-t-sm" style={{ bottom: height - upH, height: Math.max(2, r.up * unit), background: upColor }} />}
                        {r.down > 0 && <div className="absolute inset-x-[30%] rounded-b-sm" style={{ top: upH + 1, height: Math.max(2, r.down * unit), background: downColor }} />}
                    </div>
                ))}
            </div>
            <div className="flex gap-2 text-[11.5px] text-faint">
                {rows.map((r) => <span key={r.label} className="flex-1 text-center">{r.label}</span>)}
            </div>
        </div>
    );
}

/** Plain column bars with the value written above each. */
export function ColumnBars({ rows, color, height = 110 }: { rows: readonly { label: string; value: number; text: string }[]; color: string; height?: number }) {
    const max = Math.max(1, ...rows.map((r) => r.value));
    return (
        <div className="flex flex-col gap-1" data-columns>
            <div className="flex items-end gap-2" style={{ height: height + 18 }}>
                {rows.map((r) => (
                    <div key={r.label} className="flex flex-1 flex-col items-center justify-end gap-1">
                        {r.value > 0 && <span className="num text-[11px] text-faint">{r.text}</span>}
                        <div className="w-3/5 rounded-t-sm" style={{ height: r.value > 0 ? Math.max(2, (r.value / max) * height) : 0, background: color }} />
                    </div>
                ))}
            </div>
            <div className="flex gap-2 border-t border-line pt-1 text-[11.5px] text-faint">
                {rows.map((r) => <span key={r.label} className="flex-1 text-center">{r.label}</span>)}
            </div>
        </div>
    );
}

/** One cell per month: agreed (green), differs (red), not reconciled (dashed). */
export function MonthCells({ cells, labels }: { cells: readonly { month: string; state: 'ok' | 'bad' | 'none' }[]; labels: Record<'ok' | 'bad' | 'none', string> }) {
    return (
        <div className="flex gap-1" data-month-cells>
            {cells.map((c) => (
                <span key={c.month} title={`${c.month} · ${labels[c.state]}`} data-cell={c.state}
                    className={`h-3 w-5 rounded-[3px] ${c.state === 'none' ? 'border border-dashed border-line-strong' : ''}`}
                    style={c.state === 'ok' ? { background: UP } : c.state === 'bad' ? { background: DOWN } : undefined} />
            ))}
        </div>
    );
}
