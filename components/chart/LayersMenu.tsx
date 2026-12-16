'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Layers, Plus, Settings2 } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import InfoTip from '@/components/ui/info-tip';
import {
    COMPARE_KINDS, LAYERS, LAYER_BY_KIND, LAYER_COLORS, MAX_PANES, canAdd, newLayer, paramText, paramsOf, validParam, type LayerGroup, type LayerOut,
} from '@/lib/chart/layers';
import type { LayerSetting } from '@/lib/chart/watch-layout';
import { MAX_TEMPLATES, MAX_TEMPLATE_NAME, type WatchTemplate } from '@/lib/chart/watch-tools';
import { Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';

const GROUPS = ['overlay', 'pane', 'long', 'fund'] as const satisfies readonly LayerGroup[];
const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;

export type LayersMenuProps = {
    layers: LayerSetting[];
    onChange: (next: LayerSetting[]) => void;
    /** Compare mode: drawdown and rolling statistics only (B265). */
    compare: boolean;
    /** The symbol pays distributions (or is a fund): TTM rate and each distribution. */
    pays: boolean;
    /** Daily volume is stored (R71). */
    volume: boolean;
    /** A reference symbol (beta, RS) was picked: load its bars (in the click, never in an effect). */
    onRef?: (symbol: string) => void;
    /** R76: the symbol is a stock (not a fund): the fundamentals group can be ticked. */
    stock?: boolean;
    /** R76: a fundamentals layer was ticked: load the stock's quarterly data (in the click). */
    onFundamentals?: () => void;
    /** R79: chart templates. Absent in compare mode. */
    templates?: TemplatesProps;
};

export type TemplatesProps = {
    list: WatchTemplate[];
    note: 'full' | 'failed' | null;
    onSave: (name: string) => void;
    onApply: (t: WatchTemplate) => void;
    onDelete: (name: string) => void;
};

/** The (i) after a layer's name: what it is, how it is worked out with the current parameters, how to read it. */
export function LayerInfo({ setting }: { setting: Pick<LayerSetting, 'kind' | 'params'> }) {
    const t = useTranslations('WatchLayers');
    const k = setting.kind as 'sma';
    const values = { ...paramsOf(setting) } as Record<string, string | number>;
    return (
        <InfoTip label={t(`${k}.name`)} guide={`layer-${setting.kind}`}>
            {t(`${k}.info`, values as { n: number })}
        </InfoTip>
    );
}

/** A layer's name and parameters as shown on a pane label or in the legend. */
export function useLayerName() {
    const t = useTranslations('WatchLayers');
    return (s: Pick<LayerSetting, 'kind' | 'params'>) => {
        const p = paramText(s);
        return `${t(`${s.kind as 'sma'}.name`)}${p ? ` ${p}` : ''}`;
    };
}

// R69: the layers button and its popover (mockup 7): one tick box per indicator, in three columns, each with its own
// parameters behind the gear; a kind that can be added twice (SMA, EMA) gets a row per line and "+ add another".
export default function LayersMenu({ layers, onChange, compare, pays, volume, onRef, stock = false, onFundamentals, templates }: LayersMenuProps) {
    const t = useTranslations('Watch.layers');
    const tl = useTranslations('WatchLayers');
    const [note, setNote] = useState<string | null>(null);
    const [gear, setGear] = useState<string | null>(null);
    const shown = compare ? layers.filter((l) => COMPARE_KINDS.includes(l.kind)) : layers;

    const add = (kind: string) => {
        setNote(null);
        if (!canAdd(layers, kind)) return setNote(t('paneLimit', { n: MAX_PANES }));
        const next = newLayer(layers, kind);
        onChange([...layers, next]);
        if (LAYER_BY_KIND.get(kind)?.ref) onRef?.(paramsOf(next).ref!);
        if (LAYER_BY_KIND.get(kind)?.fundamentals) onFundamentals?.();
    };
    const remove = (uid: string) => { setNote(null); onChange(layers.filter((l) => l.uid !== uid)); };
    const setParams = (uid: string, params: LayerSetting['params']) => onChange(layers.map((l) => (l.uid === uid ? { ...l, params: { ...l.params, ...params } } : l)));

    const why = (kind: string): string | null => {
        const def = LAYER_BY_KIND.get(kind)!;
        if (compare && !def.compare) return t('compareOnly');
        if (def.stock && !stock) return t('stockOnly');
        if (def.payer && !pays) return t('payerOnly');
        if (def.volume && !volume) return t('noVolume');
        return null;
    };

    return (
        <Popover onOpenChange={(o) => { if (!o) { setNote(null); setGear(null); } }}>
            <PopoverTrigger asChild>
                <button type="button" className="btn btn-ghost h-7 gap-1 border border-line px-2" data-layers-button aria-label={t('buttonLabel', { n: shown.length })}>
                    <Layers className="size-3.5" aria-hidden />
                    <span>{t('button', { n: shown.length })}</span>
                </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-[min(92vw,960px)] p-3" data-layers-menu>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                    <p className="text-[13px] font-semibold">{t('title')}</p>
                    {templates && <span className="ms-auto"><TemplateBar {...templates} /></span>}
                </div>
                {note && <p className="mb-2 rounded-md bg-warn/10 px-2 py-1 text-[12px] text-warn" role="alert" data-layers-note>{note}</p>}
                {compare && <p className="mb-2 text-[12px] text-muted-foreground" data-compare-only>{t('compareOnly')}</p>}
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {GROUPS.map((g) => (
                        <section key={g} aria-label={t(`groups.${g}`)} className="min-w-0">
                            <h3 className="mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-faint">{t(`groups.${g}`)}</h3>
                            <ul className="flex flex-col gap-0.5">
                                {LAYERS.filter((d) => d.group === g).map((d) => {
                                    const blocked = why(d.kind);
                                    const on = layers.filter((l) => l.kind === d.kind);
                                    const rows = on.length ? on : [null];
                                    return rows.map((l, i) => (
                                        <li key={l?.uid ?? d.kind} className={cn('rounded-md px-1.5 py-1', blocked && 'opacity-50')} data-layer-row={d.kind} title={blocked ?? undefined}>
                                            <div className="flex items-center gap-1.5 text-[12.5px]">
                                                <input type="checkbox" className="size-3.5" checked={!!l} disabled={!!blocked}
                                                    aria-label={tl(`${d.kind as 'sma'}.name`)} data-layer-toggle={d.kind}
                                                    onChange={() => (l ? remove(l.uid) : add(d.kind))} />
                                                <span className="min-w-0 truncate">{tl(`${d.kind as 'sma'}.name`)}</span>
                                                {l && paramText(l) && <span className="mono text-[11.5px] text-muted-foreground">{paramText(l)}</span>}
                                                <LayerInfo setting={l ?? { kind: d.kind, params: {} }} />
                                                <span className="ms-auto flex items-center">
                                                    {l && (d.params.length > 0 || d.ref) && (
                                                        <button type="button" className="btn btn-ghost size-6 p-0" aria-label={t('settings', { name: tl(`${d.kind as 'sma'}.name`) })}
                                                            aria-expanded={gear === l.uid} data-layer-gear={l.uid} onClick={() => setGear(gear === l.uid ? null : l.uid)}>
                                                            <Settings2 className="size-3.5" aria-hidden />
                                                        </button>
                                                    )}
                                                </span>
                                            </div>
                                            {l && gear === l.uid && <ParamForm setting={l} onSave={(p) => { setParams(l.uid, p); if (typeof p.ref === 'string') onRef?.(p.ref); }} />}
                                            {d.multi && l && i === rows.length - 1 && !blocked && (
                                                <button type="button" className="mt-0.5 flex items-center gap-1 text-[11.5px] text-muted-foreground hover:text-foreground" data-layer-add={d.kind} onClick={() => add(d.kind)}>
                                                    <Plus className="size-3" aria-hidden />{t('addAnother')}
                                                </button>
                                            )}
                                        </li>
                                    ));
                                })}
                            </ul>
                        </section>
                    ))}
                </div>
                <p className="mt-2 text-[11.5px] text-faint">{t('foot')}</p>
            </PopoverContent>
        </Popover>
    );
}

function ParamForm({ setting, onSave }: { setting: LayerSetting; onSave: (p: LayerSetting['params']) => void }) {
    const t = useTranslations('Watch.layers');
    const def = LAYER_BY_KIND.get(setting.kind)!;
    const current = paramsOf(setting);
    const [vals, setVals] = useState<Record<string, string>>(() => {
        const o: Record<string, string> = {};
        for (const p of def.params) o[p.key] = String(current[p.key]);
        if (def.ref) o.ref = current.ref ?? '';
        return o;
    });
    const [bad, setBad] = useState<string | null>(null);
    const submit = (e: FormEvent) => {
        e.preventDefault();
        const out: LayerSetting['params'] = {};
        for (const p of def.params) {
            const n = validParam(setting.kind, p.key, vals[p.key] ?? '');
            if (n === null) return setBad(p.key);
            out[p.key] = n;
        }
        if (def.ref) {
            const r = (vals.ref ?? '').trim().toUpperCase();
            if (!SYMBOL.test(r)) return setBad('ref');
            out.ref = r;
        }
        setBad(null);
        onSave(out);
    };
    return (
        <form onSubmit={submit} noValidate className="mt-1 flex flex-wrap items-end gap-2 ps-5 text-[11.5px]" data-layer-params={setting.uid}>
            {def.params.map((p) => (
                <label key={p.key} className="flex flex-col gap-0.5">
                    <span className="text-muted-foreground">{t(`paramNames.${p.key as 'n'}`)}</span>
                    <input type="number" inputMode="decimal" min={p.min} max={p.max} step={p.step ?? 1} value={vals[p.key] ?? ''} data-param={p.key}
                        aria-invalid={bad === p.key} onChange={(e) => setVals({ ...vals, [p.key]: e.target.value })}
                        className={cn('h-6 w-16 rounded border border-input bg-transparent px-1', bad === p.key && 'border-destructive')} />
                    <span className={cn('text-[10.5px]', bad === p.key ? 'text-destructive' : 'text-faint')}>
                        {bad === p.key ? t('invalid', { min: p.min, max: p.max }) : t('range', { min: p.min, max: p.max })}
                    </span>
                </label>
            ))}
            {def.ref && (
                <label className="flex flex-col gap-0.5">
                    <span className="text-muted-foreground">{t('refLabel')}</span>
                    <input value={vals.ref ?? ''} maxLength={10} data-param="ref" aria-invalid={bad === 'ref'} onChange={(e) => setVals({ ...vals, ref: e.target.value })}
                        className={cn('mono h-6 w-16 rounded border border-input bg-transparent px-1 uppercase', bad === 'ref' && 'border-destructive')} />
                    <span className="text-[10.5px] text-faint">&nbsp;</span>
                </label>
            )}
            <button type="submit" className="btn btn-primary h-6 px-2" data-param-save>OK</button>
        </form>
    );
}

/** Under the toolbar: the lines on the price with their colours and (i), and why a chosen layer shows nothing. */
export function LayerLegend({ outs, settings }: { outs: LayerOut[]; settings: LayerSetting[] }) {
    const t = useTranslations('Watch.layers');
    const name = useLayerName();
    const byUid = new Map(settings.map((s) => [s.uid, s]));
    let colour = 0;
    const items = outs.map((o) => {
        const s = byUid.get(o.uid);
        if (!s) return null;
        const main = o.where === 'main' && !o.empty;
        const c = main ? LAYER_COLORS[colour++ % LAYER_COLORS.length] : null;
        if (!main && !o.empty) return null;
        const ref = paramsOf(s).ref ?? '';
        return (
            <li key={o.uid} className="flex items-center gap-1" data-legend={o.kind} data-empty={o.empty}>
                {c && <span className="inline-block h-0.5 w-3 rounded" style={{ background: c }} aria-hidden />}
                <span className={cn(o.empty && 'text-faint')}>{name(s)}</span>
                <LayerInfo setting={s} />
                {o.empty && <span className="text-faint">· {t(o.empty, { ref })}</span>}
            </li>
        );
    }).filter(Boolean);
    if (!items.length) return null;
    return <ul className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-muted-foreground" data-layer-legend>{items}</ul>;
}

/** R79: "save as template" and "apply a template", at the top right of the layers popover. */
function TemplateBar({ list, note, onSave, onApply, onDelete }: TemplatesProps) {
    const t = useTranslations('Watch.templates');
    const [open, setOpen] = useState<'save' | 'apply' | null>(null);
    const [name, setName] = useState('');
    return (
        <div className="relative flex items-center gap-1 text-[12px]" data-templates>
            <button type="button" className={cn('btn h-6 px-2', open === 'save' ? 'btn-primary' : 'btn-ghost')} onClick={() => setOpen(open === 'save' ? null : 'save')} data-template-save-open>{t('save')}</button>
            <button type="button" className={cn('btn h-6 px-2', open === 'apply' ? 'btn-primary' : 'btn-ghost')} onClick={() => setOpen(open === 'apply' ? null : 'apply')} data-template-apply-open>{t('apply')}</button>
            <InfoTip label={t('title')} guide="watch-tools">{t('info')}</InfoTip>
            {open === 'save' && (
                <form className="absolute right-0 top-full z-10 mt-1 flex gap-1 rounded-md border border-line bg-card p-1.5 shadow" data-template-form
                    onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onSave(name.trim()); setName(''); setOpen(null); } }}>
                    <input value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_TEMPLATE_NAME} placeholder={t('name')} aria-label={t('name')} autoFocus
                        className="h-6 w-36 rounded border border-input bg-transparent px-1.5" data-template-name />
                    <button type="submit" className="btn btn-primary h-6 px-2" data-template-save>{t('saveOk')}</button>
                </form>
            )}
            {open === 'apply' && (
                <ul className="absolute right-0 top-full z-10 mt-1 flex w-56 flex-col gap-0.5 rounded-md border border-line bg-card p-1.5 shadow" data-template-list>
                    {!list.length && <li className="px-1 text-faint">{t('none')}</li>}
                    {list.map((x) => (
                        <li key={x.name} className="flex items-center gap-1">
                            <button type="button" className="min-w-0 flex-1 truncate rounded px-1.5 py-0.5 text-start hover:bg-hover" data-template-apply={x.name} onClick={() => { onApply(x); setOpen(null); }}>{x.name}</button>
                            <button type="button" className="btn btn-ghost size-6 p-0" aria-label={t('delete', { name: x.name })} onClick={() => onDelete(x.name)}><Trash2 className="size-3" aria-hidden /></button>
                        </li>
                    ))}
                </ul>
            )}
            {note && <span className="text-warn" role="alert" data-template-note>{note === 'full' ? t('full', { n: MAX_TEMPLATES }) : t('failed')}</span>}
        </div>
    );
}
