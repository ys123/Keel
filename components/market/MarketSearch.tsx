'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { searchStocks } from '@/lib/background/client';
import { cn } from '@/lib/utils';

type Row = { symbol: string; name?: string };
const MAX_ROWS = 8;
const DEBOUNCE_MS = 300;

// R30/R80: the watch page's search box. Focused and empty, it lists the last eight symbols opened (the page's own
// list, no request); typing turns it into search results (through /api/background, after a pause in typing). ↓ ↑
// pick, Enter opens the symbol's watch view, Esc closes. Replaces the "recently viewed" row under the title.
export default function MarketSearch({ recent }: { recent: string[] }) {
    const t = useTranslations('Market');
    const router = useRouter();
    const listId = useId();
    const [q, setQ] = useState('');
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);
    const [found, setFound] = useState<Row[] | null>(null);
    const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const seq = useRef(0);
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

    const typing = q.trim().length > 0;
    const rows: Row[] = typing ? (found ?? []).slice(0, MAX_ROWS) : recent.slice(0, MAX_ROWS).map((symbol) => ({ symbol }));

    const change = (v: string) => {
        setQ(v);
        setActive(0);
        setOpen(true);
        if (timer.current) clearTimeout(timer.current);
        const query = v.trim();
        if (!query) { setFound(null); setState('idle'); return; }
        setState('busy');
        const n = ++seq.current;
        timer.current = setTimeout(() => {
            searchStocks(query).then((r) => {
                if (n !== seq.current) return;
                setFound((r ?? []).map((s) => ({ symbol: s.symbol, name: s.name })));
                setState('idle');
            }, () => { if (n === seq.current) { setFound([]); setState('failed'); } });
        }, DEBOUNCE_MS);
    };
    const go = (symbol: string) => {
        setOpen(false);
        setQ('');
        setFound(null);
        router.push(`/stocks/${encodeURIComponent(symbol)}?view=watch`);
    };
    const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => (rows.length ? (i + 1) % rows.length : 0)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (rows.length ? (i - 1 + rows.length) % rows.length : 0)); }
        else if (e.key === 'Enter') { const r = rows[active]; if (open && r) { e.preventDefault(); go(r.symbol); } }
        else if (e.key === 'Escape') { if (open) { e.preventDefault(); e.stopPropagation(); setOpen(false); } }
    };

    const empty = typing
        ? state === 'busy' ? t('searching') : state === 'failed' ? t('searchFailed') : t('noMatch', { query: q.trim() })
        : t('recentNone');
    return (
        <div className="relative w-full sm:w-64" data-market-search>
            <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-faint" aria-hidden />
            <input type="search" value={q} onChange={(e) => change(e.target.value)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKey}
                placeholder={t('search')} aria-label={t('search')} role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
                aria-activedescendant={open && rows[active] ? `${listId}-${active}` : undefined} maxLength={64}
                className="h-9 w-full rounded-md border border-input bg-transparent ps-8 pe-2 text-[13px]" data-market-search-input />
            {open && (
                <div className="absolute end-0 top-full z-40 mt-1 w-full min-w-56 rounded-lg border border-line bg-popover p-1 text-[13px] shadow-lg" data-market-search-menu={typing ? 'results' : 'recent'}>
                    <p className="px-2 py-1 text-[11px] text-muted-foreground">{typing ? t('results') : t('recent')}</p>
                    {rows.length === 0 ? <p className="px-2 py-1.5 text-muted-foreground" data-market-search-empty>{empty}</p> : (
                        <ul id={listId} role="listbox" aria-label={typing ? t('results') : t('recent')}>
                            {rows.map((r, i) => (
                                <li key={r.symbol} id={`${listId}-${i}`} role="option" aria-selected={i === active} data-market-search-row={r.symbol}
                                    onMouseDown={(e) => { e.preventDefault(); go(r.symbol); }} onMouseEnter={() => setActive(i)}
                                    className={cn('flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-popover-foreground', i === active && 'bg-hover')}>
                                    <span className="mono w-16 shrink-0 font-semibold">{r.symbol}</span>
                                    {r.name && <span className="truncate text-muted-foreground">{r.name}</span>}
                                </li>
                            ))}
                        </ul>
                    )}
                    {!typing && recent.length > 0 && <p className="px-2 pb-1 pt-0.5 text-[11px] text-faint">{t('recentHint')}</p>}
                </div>
            )}
        </div>
    );
}
