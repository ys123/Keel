import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// In app/globals.css `--color-muted` is the hover *background* shade (oklch 0.27), so a bare `text-muted` class paints
// text almost the colour of a card. The R51 InfoTip did that and every tip was unreadable (2026-12-13). Secondary text
// is `text-muted-foreground`; tip/popover text is `text-popover-foreground`.
const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
        const p = join(dir, name);
        if (name === 'node_modules' || name.startsWith('.')) return [];
        return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|css)$/.test(name) ? [p] : [];
    });

describe('no text-muted (background shade) used as a text colour', () => {
    it('app, components and lib never use a bare text-muted class', () => {
        const hits = ['app', 'components', 'lib'].flatMap(walk).flatMap((file) =>
            readFileSync(file, 'utf8')
                .split('\n')
                .map((line, i) => (/(^|[\s"'`:])text-muted(?![-\w])/.test(line) ? `${file}:${i + 1}` : null))
                .filter(Boolean),
        );
        expect(hits).toEqual([]);
    });

    it('InfoTip content uses the popover foreground on the popover background', () => {
        const src = readFileSync('components/ui/info-tip.tsx', 'utf8');
        expect(src).toContain('text-popover-foreground');
        expect(src).toContain('bg-popover');
    });
});
