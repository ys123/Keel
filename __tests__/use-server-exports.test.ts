// A 'use server' file may export async functions only (and types): anything else fails `next build`, which vitest and
// tsc do not catch. Found when R61's pull.actions exported two number constants.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
});

describe("'use server' exports", () => {
    it('only async functions and types', () => {
        const bad: string[] = [];
        for (const f of ['lib', 'app', 'components'].flatMap(files)) {
            const src = readFileSync(f, 'utf8');
            if (!/^\s*(['"])use server\1;?/.test(src)) continue;
            src.split('\n').forEach((line, i) => {
                if (!line.startsWith('export ')) return;
                if (/^export (async function|type |interface |default async function)/.test(line)) return;
                if (/^export const \w+ = ?(cache\()?async\b/.test(line)) return;
                bad.push(`${f}:${i + 1}: ${line.trim()}`);
            });
        }
        expect(bad).toEqual([]);
    });
});
