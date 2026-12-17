'use client';

import * as React from 'react';
import Link from 'next/link';
import { Info } from 'lucide-react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { usePortalContainer } from '@/components/ui/portal-container';

// R51: a long explanation ("why, how it is computed, where the data comes from") behind a small (i) icon. Opens on
// hover after ~150 ms and closes when the pointer leaves, opens on keyboard focus, toggles on click or tap, closes on
// Esc. One open at a time across the page. Closed in print and in the screenshot run (nothing renders until opened).
// Never put here what blocks an action, a money step, the next step of an empty state, or a number itself.

const OPEN_DELAY_MS = 150;
const CLOSE_DELAY_MS = 120;
const OPEN_EVENT = 'infotip:open';

type InfoTipProps = {
    /** What it explains, for the button's aria-label: "说明：{label}". */
    label: string;
    children: React.ReactNode;
    /** Anchor in the user guide, e.g. "total-return" → /guide#total-return (R53). */
    guide?: string;
    className?: string;
    side?: 'top' | 'bottom' | 'left' | 'right';
    align?: 'start' | 'center' | 'end';
};

export default function InfoTip({ label, children, guide, className, side = 'bottom', align = 'start' }: InfoTipProps) {
    const t = useTranslations('InfoTip');
    const id = React.useId();
    const container = usePortalContainer();
    const [open, setOpen] = React.useState(false);
    const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const clear = () => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
    };
    const set = React.useCallback((next: boolean) => {
        setOpen(next);
        if (next) window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: id }));
    }, [id]);
    const later = (next: boolean, ms: number) => {
        clear();
        timer.current = setTimeout(() => set(next), ms);
    };

    // One open at a time: another tip opening closes this one
    React.useEffect(() => {
        const onOther = (e: Event) => {
            if ((e as CustomEvent<string>).detail !== id) setOpen(false);
        };
        window.addEventListener(OPEN_EVENT, onOther);
        return () => {
            window.removeEventListener(OPEN_EVENT, onOther);
            clear();
        };
    }, [id]);

    return (
        <PopoverPrimitive.Root open={open} onOpenChange={set}>
            <PopoverPrimitive.Trigger asChild>
                <button
                    type="button"
                    aria-label={t('label', { label })}
                    data-infotip=""
                    className={cn('inline-flex size-5 flex-none items-center justify-center rounded-full align-middle text-faint transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring print:hidden', className)}
                    onPointerEnter={(e) => { if (e.pointerType === 'mouse') later(true, OPEN_DELAY_MS); }}
                    onPointerLeave={(e) => { if (e.pointerType === 'mouse') later(false, CLOSE_DELAY_MS); }}
                    onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) { clear(); set(true); } }}
                    onClick={(e) => { e.preventDefault(); clear(); set(!open); }}
                >
                    <Info className="size-3.5" aria-hidden />
                </button>
            </PopoverPrimitive.Trigger>
            <PopoverPrimitive.Portal container={container}>
                <PopoverPrimitive.Content
                    side={side}
                    align={align}
                    sideOffset={6}
                    collisionPadding={12}
                    data-infotip-content=""
                    onOpenAutoFocus={(e) => e.preventDefault()}
                    onPointerEnter={() => clear()}
                    onPointerLeave={(e) => { if (e.pointerType === 'mouse') later(false, CLOSE_DELAY_MS); }}
                    className="z-50 grid max-w-[320px] gap-1.5 rounded-lg border border-line-strong bg-popover px-3 py-2.5 text-[12.5px] leading-relaxed text-popover-foreground shadow-lg shadow-black/40 outline-none print:hidden"
                >
                    {children}
                    {guide && (
                        <Link href={`/guide#${guide}`} target="_blank" rel="noopener" className="text-[12px] text-brand-ink underline-offset-2 hover:underline">
                            {t('more')}
                        </Link>
                    )}
                </PopoverPrimitive.Content>
            </PopoverPrimitive.Portal>
        </PopoverPrimitive.Root>
    );
}

/** Several paragraphs inside one tip. */
export const TipText = ({ children }: { children: React.ReactNode }) => <p className="m-0">{children}</p>;
