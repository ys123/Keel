'use client';

import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useNarrow } from '@/hooks/useNarrow';
import { usePortalContainer } from '@/components/ui/portal-container';
import { cn } from '@/lib/utils';

type Props = {
    trigger: React.ReactElement;
    children: React.ReactNode;
    /** The sheet's accessible name (narrow screens). */
    title: string;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    align?: 'start' | 'center' | 'end';
    /** Classes for the popover (wide screens). */
    className?: string;
    /** data-* attributes on the content, in both forms. */
    data?: Record<string, string | true>;
};

// R80: a popover on a wide screen, a sheet sliding up from the bottom, full width, under 900 px (iPad portrait, phones).
export default function SheetPopover({ trigger, children, title, open, onOpenChange, align = 'start', className, data = {} }: Props) {
    const narrow = useNarrow();
    const container = usePortalContainer();
    const attrs = Object.fromEntries(Object.entries(data).map(([k, v]) => [`data-${k}`, v === true ? '' : v]));
    if (narrow) {
        return (
            <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
                <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
                <DialogPrimitive.Portal container={container}>
                    <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-page/60" />
                    <DialogPrimitive.Content aria-describedby={undefined} {...attrs} data-sheet=""
                        className="fixed inset-x-0 bottom-0 z-50 max-h-[80vh] overflow-y-auto rounded-t-2xl border-t border-line bg-popover p-3 pb-6 text-popover-foreground shadow-lg outline-hidden">
                        <span className="mx-auto mb-2 block h-1 w-10 rounded-full bg-line-strong" aria-hidden />
                        <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
                        {children}
                    </DialogPrimitive.Content>
                </DialogPrimitive.Portal>
            </DialogPrimitive.Root>
        );
    }
    return (
        <Popover open={open} onOpenChange={onOpenChange}>
            <PopoverTrigger asChild>{trigger}</PopoverTrigger>
            <PopoverContent align={align} className={cn(className)} {...attrs}>{children}</PopoverContent>
        </Popover>
    );
}
