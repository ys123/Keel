'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from '@/lib/toast';
import { setFundingDay, type FundingState } from '@/lib/actions/funding.actions';
import { MAX_FUNDING_DAY, MIN_FUNDING_DAY } from '@/lib/nyse-calendar';

// Monthly funding day (R9): the first buy of a cycle is the first NYSE trading day after it. A change starts with the
// next cycle; this cycle's dates and amounts stay as they are.
export default function FundingDayCard({ state }: { state: FundingState }) {
    const t = useTranslations('FundingDay');
    const router = useRouter();
    const [value, setValue] = useState(String(state.next));
    const [pending, start] = useTransition();
    const save = () => start(async () => {
        try {
            const res = await setFundingDay(Number(value));
            if (!res.ok) return void toast.error(t('invalid', { min: MIN_FUNDING_DAY, max: MAX_FUNDING_DAY }));
            toast.success(t('saved', { from: res.from ?? '' }));
            router.refresh();
        } catch {
            toast.error(t('failed'));
        }
    });
    return (
        <form className="flex flex-col gap-2 pt-2 text-[13px]" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <div className="profile-row">
                <label htmlFor="funding-input">{t('label')}</label>
                <input id="funding-input" type="number" min={MIN_FUNDING_DAY} max={MAX_FUNDING_DAY} step={1} value={value} onChange={(e) => setValue(e.target.value)}
                    className="num h-8 w-20 rounded-md border border-input bg-transparent px-2" />
                <button type="submit" className="btn btn-primary h-8" disabled={pending || Number(value) === state.next}>{t('save')}</button>
            </div>
        </form>
    );
}
