'use client';

import { useCallback, useRef, useState } from 'react';
import { clearWatchDrawings, deleteWatchDrawing, getWatchDrawings, saveWatchDrawing } from '@/lib/background/client';
import type { Drawing } from '@/lib/chart/drawings';

export type DrawingsApi = {
    symbol: string;
    items: Drawing[];
    note: 'full' | 'failed' | null;
    /** Read another symbol's drawings (the single chart's symbol was changed by a click). */
    load: (symbol: string) => void;
    create: (d: Drawing) => void;
    update: (d: Drawing) => void;
    remove: (id: string) => void;
    clear: () => void;
};

/** R80: a text note carries the address it was written on (the review page links back to that view). */
const withView = (d: Drawing) => (d.kind === 'text' && typeof window !== 'undefined' ? { ...d, view: `${window.location.pathname}${window.location.search}` } : d);

type Fns = { get: typeof getWatchDrawings; save: typeof saveWatchDrawing; del: typeof deleteWatchDrawing; clear: typeof clearWatchDrawings };
const DEFAULT_FNS: Fns = { get: getWatchDrawings, save: saveWatchDrawing, del: deleteWatchDrawing, clear: clearWatchDrawings };

// R70: one symbol's drawings, changed on screen first and then written through /api/background (each write is a
// click or a drag; nothing is sent from an effect or a timer). A refused write (the 200 cap, an error) is undone.
export function useDrawings(symbol: string, initial: Drawing[] = [], fns: Fns = DEFAULT_FNS): DrawingsApi {
    const [state, setState] = useState<{ symbol: string; items: Drawing[] }>({ symbol, items: initial });
    const [note, setNote] = useState<DrawingsApi['note']>(null);
    const items = useRef(state.items);
    items.current = state.symbol === symbol ? state.items : [];
    const set = (s: string, next: Drawing[]) => setState({ symbol: s, items: next });

    const load = useCallback((s: string) => {
        setState({ symbol: s, items: [] });
        fns.get(s).then((got) => setState((cur) => (cur.symbol === s ? { symbol: s, items: got } : cur)), () => {});
    }, [fns]);
    const create = (d: Drawing) => {
        setNote(null);
        const before = items.current;
        set(symbol, [...before, d]);
        fns.save(withView(d)).then((r) => {
            if (r.ok) return;
            setState((cur) => ({ ...cur, items: cur.items.filter((x) => x.id !== d.id) }));
            setNote(r.reason === 'full' ? 'full' : 'failed');
        }, () => { setState((cur) => ({ ...cur, items: cur.items.filter((x) => x.id !== d.id) })); setNote('failed'); });
    };
    const update = (d: Drawing) => {
        setNote(null);
        const prev = items.current.find((x) => x.id === d.id);
        set(symbol, items.current.map((x) => (x.id === d.id ? d : x)));
        const undo = () => { if (prev) setState((cur) => ({ ...cur, items: cur.items.map((x) => (x.id === d.id ? prev : x)) })); setNote('failed'); };
        fns.save(withView(d)).then((r) => { if (!r.ok) undo(); }, undo);
    };
    const remove = (id: string) => {
        setNote(null);
        set(symbol, items.current.filter((x) => x.id !== id));
        fns.del(id).catch(() => setNote('failed'));
    };
    const clear = () => {
        setNote(null);
        set(symbol, []);
        fns.clear(symbol).catch(() => setNote('failed'));
    };
    return { symbol, items: items.current, note, load, create, update, remove, clear };
}
