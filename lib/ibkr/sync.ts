import 'server-only';
import { connectToDatabase } from '@/database/mongoose';
import { actionRuleModel, ledgerImportModel } from '@/database/models/ledger.model';
import { ibkrConnectionModel } from '@/database/models/ibkr-connection.model';
import { providerEventModel } from '@/database/models/provider-event.model';
import { decryptSecret, secretAad } from '@/lib/secrets/crypto';
import { fetchFlexStatement, maskToken, type FlexError } from '@/lib/ibkr/flex';
import { parseFlexXml, type IbkrRules } from '@/lib/ibkr/parse';
import { tokenState } from '@/lib/ibkr/token';
import { holdRejectedImport, scopeOf } from '@/lib/ledger/import-review';
import { FlexConflict, ReinvestmentImportConflict, writeImport } from '@/lib/ledger/store';
import { nowInNewYork } from '@/lib/nyse-calendar';
import type { CashFlowType } from '@/lib/ledger/types';
import { getAllPortfolios, getPortfolios } from '@/lib/portfolio';
import { connectionPortfolioId } from '@/lib/portfolio-rules';

export const IBKR_SECRET_PURPOSE = 'ibkr_flex';

export type IbkrSyncError = FlexError | 'notConnected' | 'unreadable' | 'notFlex' | 'invalidTrade' | 'invalidCash' | 'unknownTypes' | 'badReinvestment' | 'reinvestmentConflict' | 'noPortfolio' | 'failed';
export type IbkrSyncResult =
    | { ok: true; added: number; skipped: number; warnings: string[] }
    | { ok: false; error: IbkrSyncError; unknown?: { action: string; count: number; example: string }[]; got?: string };

/** The decrypted token and Query ID, server side only. Never returned by an action. */
export async function readIbkrCredentials(userId: string): Promise<{ state: 'none' } | { state: 'unreadable' } | { state: 'ok'; token: string; queryId: string; expiresOn: string }> {
    const db = await connectToDatabase();
    const row = await ibkrConnectionModel(db).findOne({ userId }).lean();
    if (!row) return { state: 'none' };
    try {
        const token = decryptSecret({ ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag }, secretAad(userId, IBKR_SECRET_PURPOSE));
        return { state: 'ok', token, queryId: row.queryId, expiresOn: row.expiresOn };
    } catch {
        return { state: 'unreadable' };
    }
}

/** R60: where an IBKR report goes: the connection's Portfolio, else the user's (first) IBKR Flex Portfolio. */
export async function ibkrPortfolioId(userId: string): Promise<string | null> {
    const db = await connectToDatabase();
    const conn = await ibkrConnectionModel(db).findOne({ userId }, { portfolioId: 1 }).lean();
    const list = await getPortfolios(userId);
    if (conn) {
        const id = connectionPortfolioId(conn);
        if (list.some((p) => p.id === id && p.source === 'ibkr_flex')) return id;
        if (conn.portfolioId || (await getAllPortfolios(userId)).some(p => p.id === id)) return null;
    }
    return list.find((p) => p.source === 'ibkr_flex')?.id ?? null;
}

async function record(userId: string, ok: boolean, patch: { error?: string; added?: number; paused?: { action: string; count: number; example: string }[]; warnings?: string[] }) {
    const db = await connectToDatabase();
    const at = new Date();
    await Promise.all([
        providerEventModel(db).create({ provider: 'ibkr', userId, ok, request: false, at, ...(patch.error ? { error: patch.error } : {}), ...(typeof patch.added === 'number' ? { added: patch.added } : {}) }),
        ibkrConnectionModel(db).updateOne({ userId }, {
            $set: { lastSyncAt: at, lastSyncOk: ok, lastError: patch.error ?? '', lastAdded: patch.added ?? 0, ...(patch.paused ? { paused: patch.paused } : {}), ...(patch.warnings ? { lastWarningCount: patch.warnings.length, lastWarnings: patch.warnings.slice(0, 20) } : {}) },
        }),
    ]).catch((e) => console.warn('[ibkr] could not record the sync:', e instanceof Error ? e.message : e));
}

/**
 * Books one Flex report into the IBKR ledger: pulled with the saved token, or `upload` (history XML exported from
 * Client Portal, R10 §5) through the same parser and de-duplication. Every outcome is written to provider_events.
 */
export async function runIbkrSync(userId: string, upload?: { fileName: string; xml: string }): Promise<IbkrSyncResult> {
    let xml = upload?.xml;
    let account: string | null = null;
    let token: string | undefined;
    if (!upload) {
        const creds = await readIbkrCredentials(userId);
        if (creds.state === 'none') return { ok: false, error: 'notConnected' };
        if (creds.state === 'unreadable') { await record(userId, false, { error: 'unreadable' }); return { ok: false, error: 'unreadable' }; }
        if (tokenState(creds.expiresOn, nowInNewYork().date).state === 'expired') {
            await record(userId, false, { error: 'expired' });
            return { ok: false, error: 'expired' };
        }
        token = creds.token;
        const flex = await fetchFlexStatement(creds.token, creds.queryId);
        if (!flex.ok) {
            await record(userId, false, { error: flex.code ? `${flex.error} (${flex.code})` : flex.error });
            return { ok: false, error: flex.error };
        }
        xml = flex.xml;
    }
    try {
        const db = await connectToDatabase();
        const rules: IbkrRules = Object.fromEntries(
            (await actionRuleModel(db).find({ userId, action: /^ibkr:/ }).lean()).map((r) => [r.action, r.type as CashFlowType]),
        );
        const parsed = parseFlexXml(xml ?? '', rules);
        account = await ibkrPortfolioId(userId);
        if (!account) {
            await record(userId, false, { error: 'noPortfolio' });
            return { ok: false, error: 'noPortfolio' };
        }
        if (!parsed.ok) {
            await holdRejectedImport(userId, account, 'ibkr_flex', xml ?? '');
            if (parsed.reason === 'invalid-cash') {
                await record(userId, false, { error: 'invalidCash' });
                return { ok: false, error: 'invalidCash' };
            }
            if (parsed.reason === 'invalid-trade') {
                await record(userId, false, { error: 'invalidTrade' });
                return { ok: false, error: 'invalidTrade' };
            }
            if (parsed.reason === 'unknown-types') {
                await record(userId, false, { error: 'unknownTypes', paused: parsed.unknown });
                return { ok: false, error: 'unknownTypes', unknown: parsed.unknown };
            }
            if (parsed.reason === 'bad-reinvestment') {
                await record(userId, false, { error: 'badReinvestment' });
                return { ok: false, error: 'badReinvestment' };
            }
            await record(userId, false, { error: `notFlex (${parsed.got})` });
            console.warn(`[ibkr] report not read as Flex XML: ${parsed.got}`);
            return { ok: false, error: 'notFlex', got: parsed.got };
        }
        // Compare the last successful import of this portfolio, even for
        // manual uploads without a Flex Web Service connection. Store no IDs.
        const accountScopeDigest = parsed.accountIds.length ? scopeOf(xml ?? '') : undefined;
        const lastAccountIds = accountScopeDigest && await ledgerImportModel(db).findOne({
            userId, account, source: 'ibkr_flex', state: 'complete', accountScopeDigest: { $exists: true },
        }, { accountScopeDigest: 1 }).sort({ _id: -1 }).lean();
        if (lastAccountIds && lastAccountIds.accountScopeDigest !== accountScopeDigest) {
            parsed.warnings.unshift('The Flex account list changed. Verify the account and closing balances before using the ledger.');
        }
        const { added, skipped } = await writeImport(userId, {
            account, source: 'ibkr_flex', fileName: upload?.fileName ?? 'Flex Web Service', text: xml ?? '',
            rows: parsed.rows, warnings: parsed.warnings, accountScopeDigest,
            statement: parsed.statement ?? undefined,
        });
        await record(userId, true, { added, paused: [], warnings: parsed.warnings });
        return { ok: true, added, skipped, warnings: parsed.warnings };
    } catch (e) {
        if (e instanceof FlexConflict && account) {
            await record(userId, false, { error: 'invalidTrade' });
            return { ok: false, error: 'invalidTrade' };
        }
        if (e instanceof ReinvestmentImportConflict) {
            await record(userId, false, { error: 'reinvestmentConflict' });
            return { ok: false, error: 'reinvestmentConflict' };
        }
        console.error('[ibkr] sync failed:', maskToken(e instanceof Error ? e.message : String(e), token));
        await record(userId, false, { error: 'failed' });
        return { ok: false, error: 'failed' };
    }
}

type SyncAllResult = { users: number; synced: number; added: number; errors: string[] };
let running: Promise<SyncAllResult> | null = null;

/**
 * The daily pull for every user with a saved connection, one after the other (IBKR limits requests per token). A call
 * that arrives while a pull is running (a cron retry, two crontab lines) waits for that one instead of starting a
 * second: two at once would spend IBKR's ten requests a minute twice and race on the same rows.
 */
export function syncAllIbkr(): Promise<SyncAllResult> {
    running ??= syncAllOnce().finally(() => { running = null; });
    return running;
}

async function syncAllOnce(): Promise<SyncAllResult> {
    const db = await connectToDatabase();
    const users = await ibkrConnectionModel(db).distinct('userId') as string[];
    const out = { users: users.length, synced: 0, added: 0, errors: [] as string[] };
    for (const userId of users) {
        const r = await runIbkrSync(userId);
        // R64's "last run" label is the crontab's: a "Sync now" click or an upload must not hide a crontab that stopped
        await ibkrConnectionModel(db).updateOne({ userId }, { $set: { lastCronAt: new Date() } }).catch(() => {});
        if (r.ok) { out.synced++; out.added += r.added; } else out.errors.push(r.error);
    }
    return out;
}
