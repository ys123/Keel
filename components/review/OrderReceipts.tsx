'use client';

import { useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { acknowledgeExecution } from '@/lib/actions/order-decision.actions';
import type { Execution, Receipt } from '@/lib/review/execution';

type Fill = { id:string; account:string; date:string; qty:number; price:number; symbol:string };

export default function OrderReceipts({ executions, rows }: { executions: Execution[]; rows: Fill[] }) {
    const t = useTranslations('Performance.orderEvidence');
    const [busy,start] = useTransition();
    const router = useRouter();
    const record = (e: Execution, status: Receipt['status'], id?: string) => {
        if (!window.confirm(t('confirmReceipt'))) return;
        start(async () => {
            const ok = await acknowledgeExecution(e.ref,e.leg,status,id).catch(() => false);
            if (!ok) toast.error(t('receiptError'));
            router.refresh();
        });
    };
    return <details className="px-3.5 py-2 text-[13px]">
        <summary className="cursor-pointer">{t('receipts')}</summary>
        <p className="my-2 text-faint">{t('receiptHint')}</p>
        {executions.map(e => <div className="space-y-1 border-t border-line py-2" key={e.ref + e.leg}>
            <b>{e.date} · {e.symbol} · {e.tif} · ${e.price.toFixed(2)} · {t(e.status)}</b>
            <p>{t('receiptQty',{ordered:e.requested,filled:e.matched,active:e.active ?? '—',cancelled:e.cancelled})}</p>
            {e.status !== 'unknown' && e.status !== 'settled' && <div className="flex flex-wrap gap-1">
                {e.status === 'placed' && <button type="button" disabled={busy} className="btn btn-ghost" onClick={()=>record(e,'accepted')}>{t('acceptReceipt')}</button>}
                {e.status !== 'cancelled' && <button type="button" disabled={busy} className="btn btn-ghost" onClick={()=>record(e,'cancelled')}>{t('cancelReceipt')}</button>}
                {rows.filter(f => f.account === e.account && f.symbol === e.symbol && f.date >= e.date &&
                    (e.tif !== 'Day' || f.date === e.date) && f.price <= e.price && f.qty + e.matched <= e.requested + 1e-8)
                    .map(f => <button key={f.id} disabled={busy} type="button" className="btn btn-ghost" onClick={()=>record(e,'fill',f.id)}>
                        {t('matchReceipt')} · {f.date} · {f.qty} × ${f.price} · {f.id.slice(-6)}
                    </button>)}
            </div>}
        </div>)}
    </details>;
}
