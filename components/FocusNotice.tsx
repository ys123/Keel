import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import Calculator from '@/components/calculator/Calculator';

// What the watchlist and stock pages show in focus mode (T10): no live prices, only this week's order.
export default async function FocusNotice() {
    const t = await getTranslations('FocusMode');
    return (
        <div className="mx-auto flex w-full max-w-[640px] flex-col gap-3">
            <p className="card p-4 text-[13px] text-faint">
                {t('notice')} <Link href="/profile?tab=prefs#focus-mode" className="underline">{t('change')}</Link>
            </p>
            <Calculator compact />
        </div>
    );
}
