'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Search, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useProfileSwitch } from './ProfileTabs';

type Destination = { id: string; name: string };
export type ConnectionMethod = {
    anchor: string;
    aliases?: string[];
    label: string;
    icon: LucideIcon;
    status?: string;
    help?: ReactNode;
    keywords?: string;
    targets?: Destination[];
    render: (target?: string) => ReactNode;
};
type Group = { label: string; methods: ConnectionMethod[] };

function readAnchor() {
    try { return decodeURIComponent(location.hash.slice(1)); } catch { return 'data-in-'; }
}

export default function BrokerDirectory({ groups, initial }: { groups: Group[]; initial: string }) {
    const t = useTranslations('BrokerDirectory');
    const { account, choose } = useProfileSwitch();
    const [anchor, setAnchor] = useState('');
    const [query, setQuery] = useState('');
    const [expanded, setExpanded] = useState(false);
    const toggle = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        const sync = () => { setAnchor(readAnchor()); setQuery(''); setExpanded(false); };
        sync();
        window.addEventListener('hashchange', sync);
        window.addEventListener('popstate', sync);
        return () => {
            window.removeEventListener('hashchange', sync);
            window.removeEventListener('popstate', sync);
        };
    }, []);

    const methods = groups.flatMap(group => group.methods);
    const byTarget = (id?: string) => methods.find(m => m.targets?.some(row => row.id === id));
    const explicit = anchor.startsWith('data-in-');
    const id = explicit ? anchor.slice('data-in-'.length) : account;
    const current = explicit || (!anchor && account) ? byTarget(id) :
        methods.find(m => m.anchor === anchor || m.aliases?.includes(anchor)) ??
        (anchor ? undefined : methods.find(m => m.anchor === initial) ?? methods[0]);
    const group = groups.find(g => current && g.methods.includes(current));
    const targets = current?.targets ?? [];
    const target = targets.find(row => row.id === id) ?? (targets.length === 1 ? targets[0] : undefined);
    const terms = query.trim().toLowerCase().split(/\s+/);
    const results = groups.map(g => ({
        ...g, methods: g.methods.filter(m => {
            const text = [g.label, m.label, m.keywords, m.status, ...(m.targets?.map(row => row.name) ?? [])].join(' ').toLowerCase();
            return terms.every(word => text.includes(word));
        }),
    })).filter(g => g.methods.length);

    function select(method: ConnectionMethod, destination?: string) {
        const next = destination ? 'data-in-' + destination : method.anchor;
        setAnchor(next);
        choose(destination ?? '', next);
        setExpanded(false);
        setQuery('');
        if (expanded) toggle.current?.focus();
    }

    return <div className="broker-directory">
        <div className="broker-mobile">
            <button ref={toggle} type="button" className="broker-toggle" aria-expanded={expanded} aria-controls="broker-list"
                onClick={() => setExpanded(!expanded)}>
                <span>{group ? group.label + ' · ' + current?.label : t('choose')}</span><ChevronDown size={16} />
            </button>
            {current?.help}
        </div>
        <nav id="broker-list" aria-label={t('choose')} data-expanded={expanded}>
            <label className="broker-search"><Search size={16} />
                <input type="search" value={query} placeholder={t('search')} aria-label={t('search')}
                    onChange={e => setQuery(e.target.value)} />
            </label>
            <div className="broker-results">
                {!results.length && <p className="p-3 text-faint" role="status">{t('none')}</p>}
                {results.map(g => <div key={g.methods[0].anchor}>
                    <h3>{g.label}</h3>
                    {g.methods.map(m => <button key={m.anchor} type="button" data-method={m.anchor}
                        aria-current={m === current ? 'true' : undefined}
                        onClick={() => select(m, m === current ? target?.id : undefined)}>
                        <m.icon size={17} /><span>{m.label}{m.status && <small>{m.status}</small>}</span><ChevronRight size={14} />
                    </button>)}
                </div>)}
            </div>
        </nav>
        <div className="broker-detail" key={current?.anchor} aria-label={current?.label} role="region">
            {current && group ? <>
                <div className="broker-heading"><current.icon size={18} /><h2>{group.label} · {current.label}</h2>{current.help}</div>
                {targets.length > 1 && <label className="grid gap-2 px-4 pt-4">{t('target')}
                    <select className="profile-select w-full" value={target?.id ?? ''} onChange={e => select(current, e.target.value)}>
                        <option value="" disabled>{t('pick')}</option>
                        {targets.map(row => <option key={row.id} value={row.id}>{row.name} · {row.id}</option>)}
                    </select>
                </label>}
                {(!targets.length || target) && <div key={target?.id}>{current.render(target?.id)}</div>}
            </> : <p role="alert" className="p-4 text-warn">{t('missing')}</p>}
        </div>
    </div>;
}
