import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

let runtimeAvailable = true;
try {
  await import('vite');
  await import('react');
  await import('react-dom/server');
} catch {
  runtimeAvailable = false;
}

const projectRoot = resolve(fileURLToPath(new URL('../../examples/vite-react', import.meta.url)));

test('real Vite middleware SSR serves React routes, API routes and the HMR client', { skip: !runtimeAvailable && 'Install Vite, React and ReactDOM to run the real runtime integration test' }, async () => {
  const { startViteReactExample } = await import('../../examples/vite-react/server.mjs');
  const server = await startViteReactExample({ port: 0 });
  const baseUrl = `http://${server.address.host}:${server.address.port}`;
  try {
    const home = await fetch(baseUrl + '/');
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /<h1>AXRNET App Router<\/h1>/);
    assert.match(html, /__AXRNET_DATA__/);
        // The React plugin preamble is an inline module. Its internal marker global
    // is not stable across plugin versions, so assert the actual refresh hooks.
    assert.match(html, /injectIntoGlobalHook\(window\)/, 'React Refresh preamble must initialize the global hook');
    assert.match(html, /window\.\$RefreshReg\$\s*=/, 'React Refresh registration hook must be initialized');
    assert.match(html, /window\.\$RefreshSig\$\s*=/, 'React Refresh signature hook must be initialized');
    const refreshPreamblePosition = html.indexOf('injectIntoGlobalHook(window)');
    const clientEntryPosition = html.indexOf('/src/entry-client.tsx');
    assert.ok(refreshPreamblePosition >= 0, 'React Refresh preamble must be injected');
    assert.ok(clientEntryPosition > refreshPreamblePosition, 'React Refresh preamble must appear before the client entry');
    assert.match(html, /\/src\/entry-client\.tsx/);

    const about = await fetch(baseUrl + '/about');
    assert.equal(about.status, 200);
    assert.match(await about.text(), /About AXRNET/);

    const blog = await fetch(baseUrl + '/blog/hello-world');
    assert.equal(blog.status, 200);
    assert.match(await blog.text(), /AXRNET Blog Article/);

    const health = await fetch(baseUrl + '/api/health');
    assert.deepEqual(await health.json(), { status: 'ok', framework: 'AXRNET', version: '0.9.7' });

    const viteClient = await fetch(baseUrl + '/@vite/client');
    assert.equal(viteClient.status, 200);
    assert.match(viteClient.headers.get('content-type') ?? '', /javascript/);
  } finally {
    await server.close();
  }
});

test('real Vite creates a client manifest and Node SSR production bundle', { skip: !runtimeAvailable && 'Install Vite, React and ReactDOM to run the real build integration test' }, async () => {
  const { buildAxrnetApp } = await import('../../packages/vite/index.mjs');
  const outputDirectory = resolve(projectRoot, '.axrnet');
  try {
    const result = await buildAxrnetApp({ root: projectRoot });
    assert.ok(result.clientManifest['src/entry-client.tsx']?.file);
    await access(resolve(outputDirectory, 'client/.vite/manifest.json'));
    await access(resolve(outputDirectory, 'server/entry-server.js'));
    const buildManifest = JSON.parse(await readFile(result.buildManifestPath, 'utf8'));
    assert.equal(buildManifest.framework, 'AXRNET');
    assert.equal(buildManifest.version, '0.9.7');
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
});
