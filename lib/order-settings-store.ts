import 'server-only';
import { connectToDatabase } from '@/database/mongoose';
import { orderSettingsModel } from '@/database/models/order-settings.model';
import { sanitizeOrderSettings, type OrderSettings } from '@/lib/order-settings';

// Server-side reader (not a server action: it takes a user id, so it must never be callable from the browser).
export async function readOrderSettings(userId: string): Promise<OrderSettings & { savedAt?: string }> {
    try {
        const db = await connectToDatabase();
        const row = await orderSettingsModel(db).findOne({ userId }, { settings: 1, updatedAt: 1 }).lean();
        const settings = sanitizeOrderSettings(row?.settings);
        // Legacy settings are mutable. A later edit cannot be attributed to an earlier order.
        return row?.updatedAt ? { ...settings, savedAt: new Date(row.updatedAt).toISOString() } : settings;
    } catch {
        return sanitizeOrderSettings(null);
    }
}
