'use server';

import { revalidatePath } from 'next/cache';
import { behaviorEventModel } from '@/database/models/behavior-event.model';
import { connectToDatabase } from '@/database/mongoose';
import { requireUserId } from '@/lib/better-auth/auth';
import { getFillQuality } from '@/lib/review/store';
import { receiptKey } from '@/lib/review/overview';

/** This is a review annotation, never an instruction to release cash or change a trade. */
export async function saveReceiptCheck(account: string, date: string, symbol: string, checked: boolean) {
    const userId = await requireUserId();
    if (typeof account !== 'string' || !account || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        typeof symbol !== 'string' || !/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol) || typeof checked !== 'boolean') return false;
    const view = await getFillQuality(false);
    if (view.planAccount !== account || !view.missed.some(m => m.date === date && m.symbol === symbol)) return false;
    const records = behaviorEventModel(await connectToDatabase());
    const filter = { userId, type: 'receipt_check' as const, ref: receiptKey(account, date, symbol) };
    if (checked) {
        await records.updateOne(filter, { $setOnInsert: { at: new Date(), date, data: { account, symbol } } }, { upsert: true });
    } else {
        await records.deleteOne(filter);
    }
    revalidatePath('/performance');
    return true;
}
