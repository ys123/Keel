'use client';

import { useTranslations } from 'next-intl';
import InfoTip from '@/components/ui/info-tip';
import type { Basis } from '@/lib/chart/spec';

export type CaptionProps = {
    /** 'compare' and 'ratio' start the line with what the chart compares; otherwise the line type. */
    kind: 'line' | 'compare' | 'ratio';
    line: Basis;
    /** Withholding rate, percent. */
    w: number;
    /** Distributions taken from the ledger as actually paid. */
    kept: number;
    lastDate: string;
    stale: boolean;
};

// R80: one line under the chart instead of three: what the line is, the withholding rate, the ledger count and the
// data's date stay visible (a stale date in the warning colour); the long sentences are in the (i) at its end (B303).
export default function ChartCaption({ kind, line, w, kept, lastDate, stale }: CaptionProps) {
    const t = useTranslations('Chart');
    const tc = useTranslations('Watch.caption');
    const post = kind !== 'line' || line === 'post';
    const head = kind === 'compare' ? tc('compare') : kind === 'ratio' ? tc('ratio') : line === 'post' ? t('basisPost') : line === 'pre' ? t('basisPre') : t('price');
    const parts = [head, ...(post ? [tc('withholding', { w })] : []), ...(post && kept > 0 ? [tc('ledger', { n: kept })] : [])];
    const long = [
        kind === 'line' ? (line === 'post' ? (kept > 0 ? t('trPostLedger', { n: kept, w }) : t('trPost', { w })) : line === 'pre' ? t('trPre') : tc('priceInfo'))
            : kind === 'ratio' ? tc('ratioInfo') : t('compare.note', { w }),
        ...(post ? [tc('where')] : []),
    ].join(' ');
    return (
        <p className="flex flex-wrap items-center justify-end gap-x-1 text-end text-[12px] text-muted-foreground" data-caption={kind}>
            <span>{parts.join(' · ')} · </span>
            <span className={stale ? 'text-warn' : undefined} data-source data-stale={stale || undefined}>{tc('source', { date: lastDate })}{stale ? tc('stale') : ''}</span>
            <InfoTip label={tc('label')} guide="total-return" align="end">{long}</InfoTip>
        </p>
    );
}
