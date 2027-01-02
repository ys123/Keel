'use client';

import { useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { FinanceLink } from '@/components/finance/Workspace';
import { formatCents } from '@/lib/ledger/money';
import { fields, kinds, ledgerFilters, recordKind, recordMatches, sources, type Filters, type ListedEntry } from '@/lib/ledger/record-filters';
import { useSwitch } from './AccountSwitch';
import Panel from '@/components/Panel';
import EntryList, { type FillMark } from './EntryList';

const pageSize = 40;

export default function LedgerRecords({ entries, marks }: { entries: ListedEntry[]; marks: Record<string, FillMark> }) {
    const t = useTranslations('Finance');
    const labels = useTranslations('LedgerPage');
    const { selected } = useSwitch();
    const params = useSearchParams();
    const filters = useMemo(() => ledgerFilters(params), [params]);
    const rows = useMemo(() => entries.filter(row => recordMatches(row, selected, filters)), [entries, selected, filters]);
    const [size, setSize] = useState(pageSize);
    const index = filters.entry ? rows.findIndex(row => row.id === filters.entry) : -1;
    const row = rows[index];
    const pageStart = index >= size ? Math.floor(index / pageSize) * pageSize : 0;
    const visible = rows.slice(pageStart, pageStart + size);
    const badRange = filters.from && filters.to && filters.from > filters.to;
    const update = (change: Filters, reset = false) => {
        const url = new URL(location.href);
        const value: Filters = reset ? {} : { ...filters, entry: '', ...change };
        for (const key of fields) {
            const v = value[key];
            if (v) url.searchParams.set(key, v);
            else url.searchParams.delete(key);
        }
        url.searchParams.set('tab', 'records');
        url.hash = '';
        if (!change.entry && !filters.entry) setSize(pageSize);
        window.history.replaceState(null, '', url.href);
    };
    const review = row && '/performance?' + new URLSearchParams({
        tab: 'cycles', account: row.account, ledger: new URLSearchParams({ ...filters, ...(selected && { account: selected }) }).toString(),
    }) + '#fill-' + encodeURIComponent(row.id);
    return <Panel id="records" title={labels('entriesTitle')} sub={labels('entriesSub', { count: rows.length })} info={labels('dash.detailsTitle')}>
        <div data-record-list>
            <div className="record-filters">
                <input type="search" maxLength={100} value={filters.symbol ?? ''} placeholder={t('search')} aria-label={t('search')} onChange={e => update({ symbol: e.target.value, exact: '' })} />
                <select value={filters.kind ?? ''} aria-label={t('kind')} onChange={e => update({ kind: e.target.value })}>
                    <option value="">{t('kind')}</option>{kinds.map(k => <option key={k} value={k}>{t(k)}</option>)}
                </select>
                <select value={filters.source ?? ''} aria-label={t('source')} onChange={e => update({ source: e.target.value })}>
                    <option value="">{t('source')}</option>{sources.map(k => <option value={k} key={k}>{labels(`sources.${k}`)}</option>)}
                </select>
                <label>{t('since')}<input type="date" value={filters.from || ''} onChange={e => update({ from: e.target.value })} /></label>
                <label>{t('until')}<input type="date" value={filters.to || ''} onChange={e => update({ to: e.target.value })} /></label>
            </div>
            <div className="finance-line px-4 pb-3">
                <span aria-live="polite" className={badRange || filters.entry && !row ? 'text-warn' : 'text-faint'}>
                    {badRange ? t('rangeError') : filters.entry && !row ? t('entryGone') : ''}
                </span>
                <button className="finance-link" onClick={() => update({}, true)}>{t('reset')}</button>
            </div>
            <EntryList entries={visible} marks={marks} names={Object.fromEntries(visible.map(e => [e.id, e.portfolioName]))}
                inspect={e => update({ entry: e.id })} />
            {pageStart + visible.length < rows.length && <button className="btn m-4" onClick={() => setSize(visible.length + pageSize)}>{t('showMore')}</button>}
            <Dialog open={!!row && params.get('tab') === 'records'} onOpenChange={v => { if (!v) update({ entry: '' }); }}>
                {row && <DialogContent className="max-h-[90dvh] overflow-y-auto">
                    <DialogTitle>{row.symbol} · {t(recordKind(row))} · {t('detail')}</DialogTitle>
                    <DialogDescription>{row.portfolioName} · {labels(`sources.${row.source}`)}</DialogDescription>
                    <dl className="finance-facts text-sm tabular-nums">
                        <div><dt>{labels('date')}</dt><dd>{row.postedDate}</dd></div>
                        <div><dt>{t('effective')}</dt><dd>{row.effectiveDate}</dd></div>
                        {row.kind === 'fill' && <>
                            <div><dt>{labels('shares')}</dt><dd>{row.qty}</dd></div>
                            <div><dt>{labels('price')}</dt><dd>${row.price}</dd></div>
                            <div><dt>{t('fees')}</dt><dd>{formatCents(row.feesCents)}</dd></div>
                        </>}
                        <div><dt>{t('cashImpact')}</dt><dd>{formatCents(row.amountCents)} {row.kind === 'fill' && row.unsettled && t('unsettled')}</dd></div>
                        <div><dt>{t('entryId')}</dt><dd className="break-all">{row.id}</dd></div>
                    </dl>
                    {row.description && <p className="finance-note break-words">{row.description}</p>}
                    <div className="finance-inline">
                        {marks[row.id] && <FinanceLink href={review}>{t('matched')}</FinanceLink>}
                        {row.symbol && <button className="finance-link" onClick={() => update({ symbol: row.symbol, exact: '1', from: '', to: '', kind: '', source: '' })}>{t('linked')}</button>}
                    </div>
                </DialogContent>}
            </Dialog>
        </div>
    </Panel>;
}
