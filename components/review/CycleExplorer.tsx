'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FinanceLink } from '@/components/finance/Workspace';
import { fixedText, formatCents } from '@/lib/ledger/money';
import { pendingWeeks } from '@/lib/review/overview';
import type { CycleReview, FillQualityView } from '@/lib/review/store';

const price = (n: number | null) => n == null ? '—' : '$' + fixedText(n);
const gap = (n: number | null) => n == null ? '—' : (n > 0 ? '+' : '') + formatCents(Math.round(n * 100));

export default function CycleExplorer({ review, quality }: { review: CycleReview | null; quality: FillQualityView | null }) {
    const f = useTranslations('Finance');
    const t = useTranslations('Performance');
    const [index, select] = useState(0);
    const row = review?.rows[index] ?? review?.rows[0];
    if (!row || !review) return null;
    const account = review.names?.[row.account] ?? row.account;
    const related = quality?.rows.filter(r => r.account === row.account && r.symbol === row.symbol && r.date >= row.d1 && r.date < row.next) ?? [];
    const pending = row.onPlan && (!quality || pendingWeeks(quality).some(m => quality.cycleOf[m.date] === row.key));
    const cash = review.idle.find(item => item.account === row.account && item.key === row.key);
    const until = new Date(Date.parse(row.next) - 86400000).toISOString().slice(0, 10);
    const status = pending ? f('unknown') : row.status === 'running' ? t('cycleRunning') :
        row.status === 'incomplete' ? t('cycleIncomplete') : f('completeCycle');
    const why = pending ? f('cycleNeedsCheck') : row.status !== 'done' ? f('cycleProvisional') : f('cycleMethod');
    const basis = '/ledger?' + new URLSearchParams({ account: row.account, tab: 'records', symbol: row.symbol, from: row.d1, to: until });
    return <section className="finance-card" data-cycle-explorer>
        <div className="finance-line">
            <h2>{f('cycleDetail')}</h2>
            <select className="rounded-lg border border-line bg-hover px-3 py-2" aria-label={f('cycleDetail')}
                value={review.rows.indexOf(row)} onChange={e => select(Number(e.target.value))}>
                {review.rows.map((item, i) => <option key={i} value={i}>
                    {item.key} · {item.symbol} · {review.names?.[item.account] ?? item.account}
                </option>)}
            </select>
        </div>
        <div className="finance-line">
            <div className="finance-inline"><b>{row.symbol} · {account}</b><span className="finance-note">{row.d1} — {until}</span></div>
            <span className={pending ? 'text-warn' : 'text-faint'}>{status}</span>
        </div>
        <p className="finance-note mt-1">{why}</p>
        <dl className="finance-kpis my-4">
            <div><dt>{t('cycleA')}</dt><dd>{price(row.avgA)}</dd></div>
            <div><dt>{t('cycleB')}</dt><dd>{price(row.avgB)}</dd></div>
            <div><dt>{f('dayOne')}</dt><dd>{price(row.p1)}</dd></div>
            <div><dt>{t('cycleTiming')}</dt><dd>{gap(row.timingUsd)}</dd></div>
            <div><dt>{t('cycleSplit')}</dt><dd>{gap(row.splitVsLumpUsd)}</dd></div>
            <div><dt>{f('wait')}</dt><dd>{cash?.waitDays == null ? '—' : f('days', { n: fixedText(cash.waitDays, 1) })}</dd></div>
        </dl>
        <div className="finance-line">
            <div className="finance-inline">
                {related.map(trade => <a key={trade.id} className="finance-link" href={'#fill-' + trade.id}>
                    {trade.date.slice(5)} · {price(trade.price)}
                </a>)}
            </div>
            <FinanceLink href={basis}>{f('checkLedger')}</FinanceLink>
        </div>
    </section>;
}
