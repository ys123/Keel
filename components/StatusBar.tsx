import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { StatusLine } from '@/lib/overview/status';

// R52: the Overview status bar (merges the old broker reminder and data-freshness panel). Renders nothing when empty.
export default function StatusBar({ lines }: { lines: StatusLine[] }) {
    const t = useTranslations('Dashboard');
    if (!lines.length) return null;
    const text = (l: StatusLine) => {
        switch (l.key) {
            case 'pendingOrder': return t('statusPendingOrder');
            case 'firstImport': return t(l.source === 'ibkr_flex' ? 'statusFirstImportIbkr' : l.source === 'manual' ? 'statusFirstImportManual' : 'statusFirstImportSchwab');
            case 'noBars': return t('statusNoBars', { symbols: (l.symbols ?? []).join(', ') });
            case 'brokerNotConnected': return t('statusIbkrNotConnected');
            case 'tokenExpired': return t('ibkrTokenExpired');
            case 'tokenExpiring': return t('ibkrTokenExpiring', { days: l.days ?? 0 });
            case 'stale': return t('freshnessStale', { symbols: (l.symbols ?? []).join(', ') });
            case 'events': return t('statusPendingEvents', { count: l.count ?? 0 });
        }
    };
    return (
        <ul className="rounded-lg bg-amber-500/10 flex flex-col divide-y divide-line text-[13px]" aria-label={t('statusLabel')} data-status-bar>
            {lines.map((l) => (
                <li key={l.key}>
                    <Link href={l.href} className="block px-3.5 py-2.5 text-amber-500 hover:bg-hover" data-status={l.key}>{text(l)}</Link>
                </li>
            ))}
        </ul>
    );
}
