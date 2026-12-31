import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
try { require.resolve('@playwright/test'); }
catch {
  console.error('Playwright is an optional E2E dependency. Install it with: pnpm add -Dw @playwright/test');
  console.error('Then install Chromium with: pnpm exec playwright install chromium');
  process.exit(2);
}
const result = spawnSync('pnpm', ['exec', 'playwright', 'test', '-c', 'tests/e2e/playwright.config.mjs'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (result.error) { console.error(result.error.message); process.exit(1); }
process.exit(result.status ?? 1);
