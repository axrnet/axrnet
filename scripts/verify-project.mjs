import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = '0.9.7';
const requiredFiles = [
  'pnpm-workspace.yaml', 'package.json', 'README.md', 'CHANGELOG.md', 'CONTRIBUTING.md',
  'docs/feature-matrix.md', 'docs/roadmap.md', 'docs/FINAL-RELEASE.md',
  'docs/architecture/rfc-0001-foundation.md', 'docs/architecture/rfc-0003-rendering-and-cache.md',
  'docs/architecture/rfc-0004-production-adapters.md', 'docs/architecture/rfc-0005-navigation-actions-and-website-tooling.md',
  'docs/architecture/rfc-0006-final-hardening-and-release.md', 'docs/design-system/ui-ux-performance.md',
  'scripts/clean.mjs', 'scripts/verify-release.mjs', 'scripts/verify-npm-pack.mjs', 'scripts/run-e2e.mjs',
  '.github/workflows/ci.yml', '.github/workflows/publish.yml',
  'compose.integration.yaml', '.env.integration.example',
  'packages/core/package.json', 'packages/core/src/index.ts', 'packages/react/src/index.ts',
  'packages/react/src/actions.ts', 'packages/node-adapter/package.json', 'packages/node-adapter/index.mjs',
  'packages/ui/package.json', 'packages/ui/src/index.ts', 'packages/ui/src/components.ts',
  'packages/ui/styles/tokens.css', 'packages/ui/styles/components.css',
  'packages/config/package.json', 'packages/logger/package.json', 'packages/validation/package.json',
  'packages/security/package.json', 'packages/app/src/actions.ts', 'packages/database/package.json',
  'packages/database-mysql/package.json', 'packages/app/package.json', 'packages/orm/package.json',
  'packages/cache/package.json', 'packages/queue/package.json', 'packages/auth/package.json',
  'packages/storage/package.json', 'packages/openapi/package.json', 'packages/testing/package.json',
  'packages/events/package.json', 'packages/scheduler/package.json', 'packages/mail/package.json',
  'packages/notifications/package.json', 'packages/realtime/package.json', 'packages/realtime/gateway.mjs',
  'packages/realtime/gateway.d.ts', 'packages/i18n/package.json', 'packages/observability/package.json',
  'packages/views/package.json', 'packages/vite/package.json', 'packages/ssr/package.json',
  'packages/cli/package.json', 'packages/cli/README.md', 'packages/seo/README.md',
  'packages/images/README.md', 'packages/cli/bin/axrnet.mjs', 'packages/create-axrnet/package.json',
  'packages/create-axrnet/README.md', 'packages/create-axrnet/bin/create-axrnet.mjs',
  'packages/vite/index.mjs', 'packages/vite/index.d.ts', 'packages/images/package.json',
  'packages/images/index.mjs', 'packages/images/index.d.ts', 'packages/seo/package.json',
  'packages/seo/src/index.ts', 'packages/node-adapter/index.d.ts', 'packages/ssr/cache.mjs',
  'packages/ssr/cache.d.ts', 'packages/ssr/prerender.mjs', 'packages/ssr/prerender.d.ts',
  'packages/vue/package.json', 'packages/vue/index.mjs', 'packages/vue/index.d.ts', 'packages/vue/README.md',
  'packages/svelte/package.json', 'packages/svelte/index.mjs', 'packages/svelte/index.d.ts', 'packages/svelte/README.md',
  'examples/admin-dashboard/server.mjs', 'examples/admin-dashboard/index.html',
  'examples/admin-dashboard/assets/app.js', 'examples/admin-dashboard/assets/styles.css',
  'examples/hello-world/server.mjs', 'examples/advanced-api/server.mjs', 'examples/app-router/server.mjs',
  'examples/vite-react/server.mjs', 'examples/vite-react/app/layout.tsx', 'examples/vite-react/app/page.tsx',
  'examples/vite-react/app/about/page.tsx', 'examples/vite-react/app/blog/[slug]/page.tsx',
  'examples/vite-react/app/api/health/route.ts', 'examples/vite-react/src/entry-client.tsx',
  'examples/vite-react/src/entry-server.tsx', 'examples/vite-react/src/styles.css', 'examples/vite-react/vite.config.ts',
  'tests/integration/vite-react-runtime.test.mjs',
  'examples/app-router/app/layout.mjs', 'examples/app-router/app/page.mjs',
  'examples/app-router/app/api/health/route.mjs', 'tests/integration/real-services.test.mjs', 'tests/integration/vite-react-runtime.test.mjs',
  'tests/e2e/playwright.config.mjs', 'tests/e2e/app-router.spec.mjs', 'examples/vite-react/server.mjs',
  'tests/modules.test.mjs', 'tests/server-actions.test.mjs', 'tests/images.test.mjs',
  'tests/seo.test.mjs', 'tests/production-adapters.test.mjs', 'tests/ssr-cache.test.mjs',
  'tests/prerender.test.mjs', 'tests/advanced-api.test.mjs', 'tests/mysql-adapter.test.mjs',
  'tests/app-router.test.mjs', 'tests/app-router-example.test.mjs', 'tests/react-adapter.test.mjs',
  'tests/node-adapter-middleware.test.mjs', 'tests/vite-runtime.test.mjs', 'tests/realtime-gateway.test.mjs',
  'tests/release-hardening.test.mjs',
  'tests/client-entry-compat.test.mjs',
];

const missing = requiredFiles.filter((file) => !existsSync(resolve(root, file)));
if (missing.length > 0) {
  console.error('\nAXRNET project files are missing. Extract the complete release archive into a new, empty folder.');
  for (const file of missing) console.error(`  - ${file}`);
  process.exit(1);
}

const expectedPackages = [
  'app', 'auth', 'cache', 'cli', 'config', 'core', 'database', 'database-mysql', 'events',
  'i18n', 'images', 'logger', 'mail', 'node-adapter', 'notifications', 'observability',
  'openapi', 'orm', 'queue', 'react', 'realtime', 'scheduler', 'security', 'seo', 'ssr',
  'storage', 'svelte', 'testing', 'ui', 'validation', 'views', 'vite', 'vue',
];
for (const packageName of expectedPackages) {
  const manifestPath = `packages/${packageName}/package.json`;
  const manifest = JSON.parse(readFileSync(resolve(root, manifestPath), 'utf8'));
  const expectedName = `@axrnet/${packageName}`;
  if (manifest.name !== expectedName || manifest.version !== version) {
    console.error(`Invalid package ${manifestPath}: expected ${expectedName}@${version}, found ${manifest.name}@${manifest.version}.`);
    process.exit(1);
  }
  if (manifest.publishConfig?.access !== 'public') {
    console.error(`Package ${expectedName} must declare publishConfig.access=public.`);
    process.exit(1);
  }
}
const generator = JSON.parse(readFileSync(resolve(root, 'packages/create-axrnet/package.json'), 'utf8'));
if (generator.name !== 'create-axrnet' || generator.version !== version) {
  console.error(`Invalid create-axrnet manifest: expected create-axrnet@${version}.`);
  process.exit(1);
}
const rootManifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
if (rootManifest.version !== version) throw new Error(`Root package version must be ${version}.`);
if (rootManifest.devDependencies?.['@axrnet/ssr'] !== 'workspace:*') throw new Error('Root test workspace must link @axrnet/ssr directly.');
const workspaceConfig = readFileSync(resolve(root, 'pnpm-workspace.yaml'), 'utf8');
if (!/allowBuilds:\s*[\s\S]*?argon2:\s*true/.test(workspaceConfig) || !/allowBuilds:\s*[\s\S]*?esbuild:\s*true/.test(workspaceConfig)) throw new Error('pnpm-workspace.yaml must explicitly allow argon2 and esbuild build scripts.');
console.log(`AXRNET project structure verified (${expectedPackages.length} official @axrnet packages plus create-axrnet, v${version}).`);
