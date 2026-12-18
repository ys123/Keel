// R60 B247: no business rule picks an account by the names 'ibkr' / 'schwab' any more. Every remaining occurrence in
// app code is on this allowlist, each with why. B248: the ledger's cards and sections come from the same values.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOTS = ['app', 'lib', 'components', 'database', 'hooks', 'scripts'];
const files = (dir: string): string[] => {
    let out: string[] = [];
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return out; }
    for (const n of names) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) out = out.concat(files(p));
        else if (/\.(ts|tsx|mjs)$/.test(n)) out.push(p);
    }
    return out;
};

/** file → why the literal is allowed there (every line of the file that has one) */
const ALLOW: Record<string, string> = {
    'lib/portfolio-rules.ts': 'the migration: the two pre-R60 accounts keep their ids',
    'lib/ibkr/parse.ts': 'IBKR parser (writeImport puts the target Portfolio id on every row)',
    'lib/ledger/schwab-csv.ts': 'Schwab parser (same)',
    'lib/actions/ibkr.actions.ts': 'audit target name of the IBKR Flex connection, not an account',
    'lib/ibkr/sync.ts': 'provider name of the IBKR Flex health row, not an account',
    'database/models/provider-event.model.ts': 'provider names',
    'database/models/audit-event.model.ts': 'audit target names',
    'components/profile/BrokerConnectionCard.tsx': 'message keys of the two import formats (source display names)',
    'scripts/seed-demo.ts': 'demo data written into the two migrated Portfolios',
    'scripts/e2e-batch12.ts': 'e2e: IBKR records for the migrated demo Portfolio, and its card / Profile anchors',
};

describe('B247 no hard-coded accounts', () => {
    it("'ibkr' / 'schwab' appear only in the migration, parsers, source/provider names and the demo seed", () => {
        const bad: string[] = [];
        for (const f of ROOTS.flatMap(files)) {
            const lines = readFileSync(f, 'utf8').split('\n');
            lines.forEach((line, i) => {
                const code = line.replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '');
                if (/'(ibkr|schwab)'/.test(code) && !ALLOW[f.replace(/\\/g, '/')]) bad.push(`${f}:${i + 1}: ${line.trim()}`);
            });
        }
        expect(bad).toEqual([]);
    });
    it('the allowlist has no stale entries', () => {
        for (const f of Object.keys(ALLOW)) expect(readFileSync(f, 'utf8'), f).toMatch(/'(ibkr|schwab)'/);
    });
    it('the old constant is gone', () => {
        expect(readFileSync('lib/ledger/types.ts', 'utf8')).not.toContain('LEDGER_ACCOUNTS');
        expect(readFileSync('database/models/ledger.model.ts', 'utf8')).not.toMatch(/enum:\s*\[\s*'schwab'/);
    });
});

describe('B248 ledger cards', () => {
    const src = readFileSync('app/(root)/ledger/page.tsx', 'utf8');
    it('one card per Portfolio plus 全部, kept in ?account=; no hard-coded broker lines', () => {
        expect(src).toContain('data-testid="account-cards"');
        expect(src).toContain("card('/ledger', null");
        expect(src).toContain('`/ledger?account=${encodeURIComponent(p.id)}`');
        expect(src).not.toMatch(/Charles Schwab|reconcileTitleIbkr/);
    });
    it('a card shows the same numbers as its dashboard (one view built per Portfolio from `values`)', () => {
        expect(src).toContain('value: values.get(v.account)!');
        expect(src).toMatch(/card\(`\/ledger\?account=\$\{encodeURIComponent\(p\.id\)\}`, p\.id, views\[i\]/);
        expect(src).toMatch(/<LedgerDashboard view=\{view\}/);
    });
});
