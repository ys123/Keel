'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Copy } from 'lucide-react';
import { cn } from '@/lib/utils';

// One tap-to-copy cell of an order card (Symbol / Quantity or Amount / Limit). Shared by the ETF and stock cards.
export default function CopyField({ label, value, big, beforeCopy }: { beforeCopy?: () => Promise<boolean>; label: string; value: string; big?: boolean }) {
    const t = useTranslations('Calculator');
    const [done, setDone] = useState(false);
    const copy = async () => {
        try {
            if (beforeCopy && !(await beforeCopy())) return;
            await navigator.clipboard.writeText(value);
            toast.success(t('copied', { value }));
            setDone(true);
            setTimeout(() => setDone(false), 900);
        } catch {
            toast.error(t('copyFailed'));
        }
    };
    return (
        <button type="button" onClick={copy} className={cn('flex min-w-0 flex-col items-start gap-1 rounded-xl border border-line bg-hover/40 px-3 py-2.5 text-start transition-colors hover:bg-hover', done && 'border-up')}>
            <span className="flex items-center gap-1 text-[11px] uppercase tracking-wide text-faint"><Copy className="size-3" />{label}</span>
            <span className={cn('num truncate font-bold', big ? 'text-[24px]' : 'text-[20px]')}>{value}</span>
        </button>
    );
}
