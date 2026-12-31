
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const configDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(configDir, '../..');

export default defineConfig({
  testDir: configDir,
  fullyParallel: false,
  reporter: 'list',

  use: {
    baseURL: 'http://127.0.0.1:3200',
    browserName: 'chromium',
    channel: process.env.CI ? undefined : 'chrome',
    headless: true,
  },

  webServer: {
    command: 'node examples/vite-react/server.mjs',
    cwd: projectRoot,
    url: 'http://127.0.0.1:3200/api/health',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
