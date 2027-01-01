import 'server-only';
import { connectToDatabase } from '@/database/mongoose';
import { decryptSecret, encryptSecret, KEY_VERSION, secretAad, type EncryptedSecret } from './crypto';

type AppCredentials = { appKey: string; appSecret: string };
type StoredPair = EncryptedSecret & { _id: string; keyVersion: number; updatedAt: Date };
export type SchwabStatus = { state: 'empty' | 'unreadable' | 'unavailable' } | { state: 'saved'; updatedAt: string };

// One atomic document per user. The pair belongs to the app, independent of any CSV portfolio.
async function connections() {
    const db = (await connectToDatabase()).connection.db;
    if (!db) throw new Error('Credential storage unavailable');
    return db.collection<StoredPair>('schwab_connections');
}

const aad = (userId: string) => secretAad(userId, 'schwab-app-v1');
const validField = (value: unknown) => typeof value === 'string' && /^[!-~]{1,512}$/.test(value);
export const validPair = (pair: AppCredentials) => validField(pair.appKey) && validField(pair.appSecret);

export async function storeSchwabCredentials(userId: string, { appKey, appSecret }: AppCredentials) {
    const encrypted = encryptSecret(JSON.stringify({ appKey, appSecret }), aad(userId));
    const result = await (await connections()).updateOne({ _id: userId }, {
        $set: { ...encrypted, keyVersion: KEY_VERSION, updatedAt: new Date() },
    }, { upsert: true });
    return result.upsertedCount ? 'save' : 'replace';
}

export async function removeSchwabCredentials(userId: string) {
    await (await connections()).deleteOne({ _id: userId });
}

// Check readability on the server. Only the state and timestamp cross the component boundary.
export async function getSchwabStatus(userId: string): Promise<SchwabStatus> {
    let row;
    try {
        row = await (await connections()).findOne({ _id: userId });
    } catch {
        return { state: 'unavailable' };
    }
    if (!row) return { state: 'empty' };
    try {
        if (row.keyVersion !== KEY_VERSION || !validPair(JSON.parse(decryptSecret(row, aad(userId))))) {
            return { state: 'unreadable' };
        }
        return { state: 'saved', updatedAt: row.updatedAt.toISOString() };
    } catch {
        return { state: 'unreadable' };
    }
}
