import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createAxrnetDevServer, buildAxrnetApp } from '../packages/vite/index.mjs';
import { createAppManifest, createAppRouter } from '../packages/app/dist/index.js';
import { createNodeServer, scanAppDirectory } from '../packages/node-adapter/index.mjs';

 test('Vite runtime loads TSX route modules through SSR and serves the App Router on one HTTP server', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axrnet-vite-dev-'));
  await mkdir(join(root, 'app', 'api', 'health'), { recursive: true });
  await writeFile(join(root, 'app', 'page.tsx'), 'export default function Page() {}');
  await writeFile(join(root, 'app', 'api', 'health', 'route.ts'), 'export function GET() {}');
  let viteClosed = false;
  let seenViteConfig;
  const loaded = new Map([
    ['/app/page.tsx', { default: 'home' }],
    ['/app/api/health/route.ts', { GET: () => ({ status: 'ok', framework: 'AXRNET' }) }],
  ]);
  const fakeVite = {
    async createServer(config) {
      seenViteConfig = config;
      return {
        middlewares(_request, _response, next) { next(); },
        async ssrLoadModule(id) {
          if (!loaded.has(id)) throw new Error(`Unknown module ${id}`);
          return loaded.get(id);
        },
        async close() { viteClosed = true; },
      };
    },
  };
  try {
    const server = await createAxrnetDevServer({
      root,
      host: '127.0.0.1',
      port: 0,
      vite: fakeVite,
      appApi: { createAppManifest, createAppRouter },
      nodeAdapter: { createNodeServer, scanAppDirectory },
      renderPage: ({ component }) => new Response(`<main>${component}</main>`, { headers: { 'content-type': 'text/html' } }),
    });
    try {
      assert.equal(seenViteConfig.server.middlewareMode, true);
      assert.equal(seenViteConfig.server.hmr.server, server.server);
      const origin = `http://127.0.0.1:${server.address.port}`;
      const page = await fetch(origin);
      assert.equal(await page.text(), '<main>home</main>');
      const api = await fetch(`${origin}/api/health`).then((response) => response.json());
      assert.deepEqual(api, { status: 'ok', framework: 'AXRNET' });
    } finally { await server.close(); }
    assert.equal(viteClosed, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Vite build orchestration creates client and SSR outputs and validates the manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axrnet-vite-build-'));
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src', 'entry-client.tsx'), 'export {};');
  await writeFile(join(root, 'src', 'entry-server.tsx'), 'export {};');
  const calls = [];
  const fakeVite = {
    async build(config) {
      calls.push(config);
      const output = resolve(root, config.build.outDir);
      if (config.build.manifest) {
        await mkdir(join(output, '.vite'), { recursive: true });
        await writeFile(join(output, '.vite', 'manifest.json'), JSON.stringify({ 'src/entry-client.tsx': { file: 'assets/entry-client-abc.js', isEntry: true } }));
      } else {
        await mkdir(output, { recursive: true });
        await writeFile(join(output, 'entry-server.js'), 'console.log("server")');
      }
    },
  };
  try {
    const result = await buildAxrnetApp({ root, vite: fakeVite });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].build.manifest, true);
    assert.equal(calls[1].build.ssr, resolve(root, 'src/entry-server.tsx'));
    assert.equal(result.clientFile, 'assets/entry-client-abc.js');
    const written = JSON.parse(await readFile(result.buildManifestPath, 'utf8'));
    assert.equal(written.framework, 'AXRNET');
    assert.equal(written.version, '0.9.7');
  } finally { await rm(root, { recursive: true, force: true }); }
});

 test('Vite config helper supplies deterministic AXRNET defaults without mutating user options', async () => {
  const { createAxrnetViteConfig } = await import('../packages/vite/index.mjs');
  const userServer = { strictPort: true };
  const plugin = { name: 'test-plugin' };
  const pluginList = [plugin];
  const config = createAxrnetViteConfig({ host: '0.0.0.0', server: userServer, plugins: pluginList });
  assert.equal(config.appType, 'custom');
  assert.equal(config.server.host, '0.0.0.0');
  assert.equal(config.server.strictPort, true);
  assert.deepEqual(config.plugins, pluginList);
  assert.notStrictEqual(config.plugins, pluginList);
  assert.deepEqual(userServer, { strictPort: true });
});


test('Vite development server mounts a server-only action registry when a secret is configured', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axrnet-vite-actions-'));
  await mkdir(join(root, 'app'), { recursive: true });
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'app', 'page.tsx'), 'export default function Page() {}');
  await writeFile(join(root, 'src', 'server-actions.ts'), 'export const serverActions = {};');
  const fakeVite = {
    async createServer() {
      return {
        middlewares(_request, _response, next) { next(); },
        async ssrLoadModule(id) {
          if (id === '/src/server-actions.ts') return { serverActions: { 'test.echo': async (input) => ({ echo: input }) } };
          if (id === '/app/page.tsx') return { default: 'home' };
          throw new Error(`Unknown module ${id}`);
        },
        async close() {},
      };
    },
  };
  try {
    const server = await createAxrnetDevServer({
      root, host: '127.0.0.1', port: 0, vite: fakeVite,
      appApi: { createAppManifest, createAppRouter },
      nodeAdapter: { createNodeServer, scanAppDirectory },
      serverActionsModule: 'src/server-actions.ts',
      serverActionSecret: '0123456789abcdef0123456789abcdef',
      renderPage: () => new Response('<main>home</main>', { headers: { 'content-type': 'text/html' } }),
    });
    try {
      const { createServerActionToken } = await import('../packages/app/dist/actions.js');
      const token = await createServerActionToken('test.echo', '0123456789abcdef0123456789abcdef');
      const response = await fetch(`http://127.0.0.1:${server.address.port}/__axrnet/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${server.address.port}` },
        body: JSON.stringify({ actionId: 'test.echo', input: { name: 'Ada' }, token }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true, data: { echo: { name: 'Ada' } } });
    } finally { await server.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});
