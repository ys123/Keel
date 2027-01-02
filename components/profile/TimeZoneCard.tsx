'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { setDisplayTimeZone } from '@/lib/actions/display-time.actions';
import { timeZoneLabel, whenFormat } from '@/lib/display-time';

const COMMON = ['Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Taipei', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'UTC'];

function allZones(): string[] {
    try {
        return Intl.supportedValuesOf('timeZone');
    } catch {
        return COMMON;
    }
}

// Display time zone: every date and time on screen (last pull, order deadline, quote time…) is shown in it. Without a
// saved zone, the instance default (DISPLAY_TIMEZONE in .env, else UTC).
export default function TimeZoneCard({ saved, fallback }: { saved: string; fallback: string }) {
    const ui = useTranslations('ProfileUI');
    const t = useTranslations('TimeZone');
    const locale = useLocale();
    const router = useRouter();
    const [value, setValue] = useState(saved);
    const [pending, start] = useTransition();
    const [zones, setZones] = useState<string[]>([]);
    const [now, setNow] = useState<Date | null>(null);
    // The server and browser can have different IANA releases. Render the browser's
    // complete list only after hydration, retaining a saved alias missing from that list.
    useEffect(() => {
        setZones(allZones().filter(z => !COMMON.includes(z)));
        let timer: ReturnType<typeof setTimeout>;
        const tick = () => {
            setNow(new Date());
            timer = setTimeout(tick, 60_000 - Date.now() % 60_000);
        };
        tick();
        return () => clearTimeout(timer);
    }, []);
    const options = useMemo(() => zones.map(z => <option key={z} value={z}>{z}</option>), [zones]);
    const effective = value || fallback;
    const save = () => start(async () => {
        try {
            const res = await setDisplayTimeZone(value);
            if (res.ok) {
                toast.success(t('saved', { zone: effective }));
                router.refresh();
            } else toast.error(t('invalid'));
        } catch {
            toast.error(t('failed'));
        }
    });
    return (
        <form className="flex flex-col gap-2 p-4 text-[13px]" onSubmit={(e) => { e.preventDefault(); save(); }} data-testid="time-zone-card">
            <div className="flex gap-2">
                <select className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2" value={value} disabled={pending} onChange={(e) => setValue(e.target.value)} aria-label={t('label')}>
                    <option value="">{t('useDefault', { zone: fallback })}</option>
                    <optgroup label={t('common')}>{COMMON.map(z => (
                        <option key={z} value={z}>{now ? `${z} · ${timeZoneLabel(locale, z)}` : z}</option>
                    ))}</optgroup>
                    <optgroup label={t('all')}>
                        {saved && !COMMON.includes(saved) && !zones.includes(saved) && <option value={saved}>{saved}</option>}
                        {options}
                    </optgroup>
                </select>
                <button type="submit" className="btn btn-primary h-8" disabled={pending || value === saved}>{t('save')}</button>
            </div>
            <p className="text-faint num" data-testid="time-zone-preview">{now && t('preview', {
                now: now.toLocaleString(locale, whenFormat(effective)), zone: timeZoneLabel(locale, effective),
            })}</p>
            <p className="text-faint">{ui('timeNote')}</p>
        </form>
    );
}
