import 'server-only';
import { connectToDatabase } from '@/database/mongoose';
import { orderSettingsModel } from '@/database/models/order-settings.model';
import { sanitizeMonthHistory, sanitizeOrderSettings, type OrderSettings } from '@/lib/order-settings';

// Server-side reader (not a server action: it takes a user id, so it must never be callable from the browser).
export async function readOrderSettings(userId: string): Promise<OrderSettings> {
    try {
        const db = await connectToDatabase();
        const row = await orderSettingsModel(db).findOne({ userId }, { settings: 1 }).lean();
        // monthHistory is server-stamped (L6-S1); sanitizeOrderSettings drops any browser copy,
        // so attach the stored one here, the only reader that may see it.
        const monthHistory = sanitizeMonthHistory((row?.settings as OrderSettings | undefined)?.monthHistory);
        return { ...sanitizeOrderSettings(row?.settings), ...(Object.keys(monthHistory).length && { monthHistory }) };
    } catch {
        return sanitizeOrderSettings(null);
    }
}
