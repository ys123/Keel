import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { AccountPoint } from '@/lib/overview/account-history';
import type { LedgerTotals } from '@/lib/ledger/value';
import { formatCents } from '@/lib/ledger/money';

const signed = (n: number) => (n > 0 ? '+' : '') + formatCents(n);
const dist = 'oklch(0.62 0.10 150)';

function History({ points }: { points: AccountPoint[] }) {
    const t = useTranslations('Dashboard');
    const last = points.at(-1);
    if (!last || last.gainCents === null) return null;
    const values = points.flatMap(p => [p.gainCents ?? 0, p.distNetCents]);
    const hi = Math.max(0, ...values);
    const lo = Math.min(0, ...values);
    const y = (v: number) => 161 - 136 * (v - lo) / (hi - lo || 1);
    const x = (i: number) => points.length === 1 ? 354 : 6 + 348 * i / (points.length - 1);
    const gy = y(last.gainCents);
    const dy = y(last.distNetCents);
    const label = dy + (dy >= gy ? 16 : -9);
    return <figure className="min-w-0">
        <figcaption className="flex flex-wrap gap-x-3 text-xs text-faint">
            <span><b className="text-up">━</b> {t('gain')}</span>
            <span><b style={{ color: dist }}>■</b> {t('net')}</span>
        </figcaption>
        <svg viewBox="0 0 360 205" className="w-full" role="img" aria-label={t('gain')}>
            {[25, 59, 93, 127, 161].map(v => <path key={v} d={`M6 ${v}h348`} stroke="currentColor" opacity=".07" />)}
            <path d={`M6 ${y(0)}h348`} stroke="currentColor" opacity=".4" strokeWidth="1.6" />
            {(['gainCents', 'distNetCents'] as const).map(key => {
                const line = points.map((p, i) => p[key] === null ? '' : `${x(i)},${y(p[key])}`).join(' ');
                const color = key === 'gainCents' ? 'var(--up)' : dist;
                const first = points.findIndex(p => p[key] !== null);
                return <g key={key}>
                    <polygon points={`${x(first)},${y(0)} ${line} 354,${y(0)}`} fill={color} opacity={key === 'gainCents' ? .15 : .48} />
                    <polyline points={line} stroke={color} fill="none" strokeWidth="2" />
                </g>;
            })}
            <circle cx="354" cy={gy} r="3" fill="var(--up)" />
            <g fill="currentColor" fontSize="12" className="num" style={{ paintOrder: 'stroke', stroke: 'var(--card)', strokeWidth: 3 }}>
                <text x="351" y={gy + (gy > dy ? 16 : -9)} textAnchor="end" fontWeight="bold" fill={last.gainCents < 0 ? 'var(--down)' : 'var(--up)'}>{signed(last.gainCents)}</text>
                <text x="351" y={label} textAnchor="end">{t('net')} {signed(last.distNetCents)}</text>
                <text x="6" y="201">{points[0].date}</text>
                <text x="354" y="201" textAnchor="end">{last.date}</text>
            </g>
        </svg>
    </figure>;
}

export default function Account({ totals, names, points, asOf }: { totals: LedgerTotals | null; names: string[]; points: AccountPoint[]; asOf?: string | null }) {
    const t = useTranslations('Dashboard');
    if (totals?.totalReturnCents == null || totals.accountValueCents === null) return (
        <section className="card p-5" data-account><h2>{t('assets')}</h2>
            <p className="my-3 text-sm text-faint">{t(totals ? 'totalReturnNoPrice' : 'totalReturnEmpty')}</p>
            <Link className="underline" href={totals ? '/ledger' : '/profile?tab=broker'}>{t(totals ? 'openLedger' : 'import')}</Link>
        </section>
    );
    const gain = totals.totalReturnCents;
    const net = totals.distributionsNetCents;
    const price = gain - net;
    return <section className="card min-w-0 p-5 @container" data-account>
        <div className="grid h-full items-center gap-5 @min-[420px]:grid-cols-[minmax(200px,4fr)_6fr]">
            <div className="flex h-full min-w-0 flex-col gap-2 text-[13px] text-faint">
                <Link className="break-words hover:underline" href="/ledger">{t('assets')} · {names.join(' + ')}</Link>
                <strong className="num break-all text-3xl text-foreground">{formatCents(totals.accountValueCents)}</strong>
                <span className="mt-3">{t('gain')}</span>
                <div className={gain < 0 ? 'num text-down' : 'num text-up'}>
                    <b className="block break-all text-2xl">{signed(gain)}</b>
                    {totals.totalReturnPct !== null && (gain > 0 ? '+' : '') + (100 * totals.totalReturnPct).toFixed(2) + '%'}
                </div>
                <div className="flex h-1.5 overflow-hidden rounded-full">
                    <span style={{ flex: Math.abs(price), background: price < 0 ? 'var(--down)' : 'var(--up)' }} />
                    <span style={{ flex: Math.abs(net), background: dist }} />
                </div>
                <div className="flex flex-wrap gap-x-2"><span>{t('priceGain')} {signed(price)}</span><span>{t('net')} {signed(net)}</span></div>
                <span className="mt-auto pt-3">{t('returnBasis', { bought: formatCents(totals.boughtCents), date: asOf ?? '—' })}<br />{t('basis', { amount: formatCents(points.at(-1)?.investedCents ?? 0), gross: signed(gain - totals.withholdingCents) })}</span>
            </div>
            <History points={points} />
        </div>
    </section>;
}
