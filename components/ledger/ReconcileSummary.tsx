import { useTranslations } from 'next-intl';
import { formatCents } from '@/lib/ledger/money';
import type { ReconcileResult } from '@/lib/ledger/derive';

export default function ReconcileSummary({ r, broker, auto, asOf }: {
    r: ReconcileResult; broker: string; auto: boolean; asOf?: string;
}) {
    const t = useTranslations('LedgerPage');
    return (
        <div className="overflow-x-auto p-4 text-[13px] tabular-nums">
            <p className={`mb-2 font-semibold ${r.ok ? 'text-up' : 'text-down'}`}>{r.ok ? t('reconcileOk') : t('reconcileBad')}</p>
            {(r.missingCash || r.missingPositions) && <p className="mb-2 text-warn" role="alert">{t('partialStatement')}</p>}
            {!r.missingCash && Math.abs(r.cash.diff) === 1 && <p className="mb-2 text-warn" role="alert">{t('centDifference')}</p>}
            <table className="w-full">
                <thead className="text-faint"><tr><th className="text-start font-medium">{t('symbol')}</th><th className="text-end font-medium">{t('ledger')}</th><th className="text-end font-medium">{broker}</th><th className="text-end font-medium">{t('diff')}</th></tr></thead>
                <tbody>
                    {r.positions.map((p) => (
                        <tr key={p.symbol} className={p.diff ? 'text-down' : ''}><td>{p.symbol}</td><td className="text-end">{p.ledger}</td><td className="text-end">{p.statement}</td><td className="text-end">{p.diff}</td></tr>
                    ))}
                    {!r.missingCash && <tr className={r.cash.diff ? 'text-down' : ''}><td>{auto ? t('tradeCash') : t('cash')}</td><td className="text-end">{formatCents(r.cash.ledger)}</td><td className="text-end">{formatCents(r.cash.statement)}</td><td className="text-end">{formatCents(r.cash.diff)}</td></tr>}
                    {r.settled && <tr className={r.settled.diff ? 'text-down' : ''}><td>{t('settledCash')} {r.settled.asOf !== asOf && r.settled.asOf}</td><td className="text-end">{formatCents(r.settled.ledger)}</td><td className="text-end">{formatCents(r.settled.statement)}</td><td className="text-end">{formatCents(r.settled.diff)}</td></tr>}
                </tbody>
            </table>
        </div>
    );
}
