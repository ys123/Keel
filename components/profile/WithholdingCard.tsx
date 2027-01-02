'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { setWithholdingRate } from '@/lib/actions/chart.actions';
import { WITHHOLDING_OPTIONS } from '@/lib/chart/series';

// R27: the US withholding rate on distributions, for the charts' after-tax total return. Default 30% (a non-resident
// without a treaty rate). Only the charts and total-return lines use it; nothing here files or estimates tax.
export default function WithholdingCard({ initial }: { initial: number }) {
    const t = useTranslations('Withholding');
    const router = useRouter();
    const [value, setValue] = useState(String(initial));
    const [pending, start] = useTransition();
    const save = () => start(async () => {
        try {
            const res = await setWithholdingRate(Number(value));
            if (!res.ok) return void toast.error(t('invalid'));
            toast.success(t('saved'));
            router.refresh();
        } catch {
            toast.error(t('failed'));
        }
    });
    return (
        <form id="withholding" className="flex flex-col gap-2 pt-2 text-[13px]" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <div className="profile-row">
                <label htmlFor="withholding-rate">{t('label')}</label>
                <select id="withholding-rate" value={value} onChange={(e) => setValue(e.target.value)} className="num h-8 rounded-md border border-input bg-transparent px-2">
                    {WITHHOLDING_OPTIONS.map((w) => <option key={w} value={String(w)}>{Math.round(w * 100)}%</option>)}
                </select>
                <button type="submit" className="btn btn-primary h-8" disabled={pending || Number(value) === initial}>{t('save')}</button>
            </div>
        </form>
    );
}
