'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { answerStockReview } from '@/lib/actions/stock-plan.actions';
import type { StockReview } from '@/lib/stock-store';

// R26: a stock 30% or more under its average cost: show the reason card and the checklist once, and record whether the
// reason still holds. A record only: no order and no suggestion; the only actions are the two answers. Quiet for 30 days afterwards.
export default function StockReviewCard({ review }: { review: StockReview }) {
    const t = useTranslations('StockReview');
    const router = useRouter();
    const [done, setDone] = useState(false);
    const [pending, start] = useTransition();
    const answer = (verdict: 'holds' | 'broken') => start(async () => {
        const res = await answerStockReview(review.symbol, verdict, review.drawdown).catch(() => null);
        if (!res?.ok) return void toast.error(t('failed'));
        setDone(true);
        toast.success(t('recorded'));
        router.refresh();
    });
    if (done) return null;
    const r = review.reason;
    return (
        <section className="card flex flex-col gap-2 p-4 text-[13px]" aria-label={t('title', { symbol: review.symbol })}>
            <h2 className="font-semibold">{t('title', { symbol: review.symbol })}</h2>
            <p className="num text-faint">{t('why', { pct: (Math.abs(review.drawdown) * 100).toFixed(1) })}</p>
            {r ? (
                <>
                    <p><b>{t('reason', { version: r.version })}</b> <span dir="auto">{r.why}</span></p>
                    <div>
                        <b>{t('invalidators')}</b>
                        <ol className="ms-5 list-decimal">{r.invalidators.map((x, i) => <li key={i} dir="auto">{x}</li>)}</ol>
                    </div>
                    <div>
                        <b>{t('checklist')}</b>
                        <ul className="ms-5 list-disc">{r.checklist.map((x, i) => <li key={i} dir="auto">{x}</li>)}</ul>
                    </div>
                </>
            ) : <p className="text-faint">{t('noReason')}</p>}
            <div className="flex flex-wrap gap-2">
                <button type="button" className="btn btn-ghost h-8" disabled={pending} onClick={() => answer('holds')}>{t('holds')}</button>
                <button type="button" className="btn btn-ghost h-8" disabled={pending} onClick={() => answer('broken')}>{t('broken')}</button>
            </div>
            <p className="text-[12px] text-faint">{t('note')}</p>
        </section>
    );
}
