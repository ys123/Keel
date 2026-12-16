// R80 (B302): the user guide's watch-page pictures from demo data (never a real account): single chart with six layers
// and drawings, the layers menu, compare (ratio), grid (Russell 2000 from seeded holdings), timeframes, full screen.
// 1280 wide at 2×, WebP ≤ 300 KB each, into public/guide/. Rerun after any change to the watch page.
//   npm run build && node scripts/guide-screenshots.mjs
import { spawnSync } from 'node:child_process';

const r = spawnSync('npx', ['tsx', 'scripts/e2e-batch11.ts', process.argv[2] || 'screens/guide'], {
    stdio: 'inherit',
    env: { ...process.env, E2E_ONLY: 'GUIDE', E2E_POWER: '1', GUIDE_OUT: process.env.GUIDE_OUT || 'public/guide' },
});
process.exit(r.status ?? 1);
