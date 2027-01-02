'use client';

// One toast at a time (L2-F7): every general toast shares the id 'app-toast', so a repeat import's result
// replaces the previous one instead of stacking, and the Toaster dismisses it on navigation so a result
// from Profile never trails onto the plan/ledger/review pages. Callers with their own lifecycle (the auth
// error) pass an explicit id and keep it.
import { toast as sonnerToast } from 'sonner';

type ToastFn = typeof sonnerToast.success;
const withId = (fn: ToastFn): ToastFn => ((message: Parameters<ToastFn>[0], options?: Parameters<ToastFn>[1]) =>
    fn(message, { id: 'app-toast', ...options })) as ToastFn;

export const toast = {
    success: withId(sonnerToast.success),
    error: withId(sonnerToast.error),
    warning: withId(sonnerToast.warning),
    info: withId(sonnerToast.info),
    dismiss: sonnerToast.dismiss,
};
