import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAxrnetDevServer } from '../packages/vite/index.mjs';
import { createAppManifest, createAppRouter } from '../packages/app/dist/index.js';
import { createNodeServer, scanAppDirectory } from '../packages/node-adapter/index.mjs';

const preamble = '<script type="module">window.__vite_plugin_react_preamble_installed__ = true;</script>';

async function withFakeVite({ renderPage, extraFiles = [], transform }) {
  const root = await mkdtemp(join(tmpdir(), 'axrnet-vite-html-transform-'));
  await mkdir(join(root, 'app'), { recursive: true });
  await writeFile(join(root, 'app', 'page.tsx'), 'export default function Page() {}');
  for (const [file, contents] of extraFiles) {
    const target = join(root, file);
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, contents);
  }

  const transformedUrls = [];
  const fakeVite = {
    async createServer() {
      return {
        middlewares(_request, _response, next) { next(); },
        async ssrLoadModule(id) {
          if (id === '/app/page.tsx') return { default: 'home' };
          if (id === '/app/api/health/route.ts') return { GET: () => ({ status: 'ok' }) };
          throw new Error(`Unexpected SSR module ${id}`);
        },
        async transformIndexHtml(url, html) {
          transformedUrls.push(url);
          return transform ? transform(url, html) : html.replace('</head>', `${preamble}</head>`);
        },
        async close() {},
      };
    },
  };

  const server = await createAxrnetDevServer({
    root,
    host: '127.0.0.1',
    port: 0,
    vite: fakeVite,
    appApi: { createAppManifest, createAppRouter },
    nodeAdapter: { createNodeServer, scanAppDirectory },
    renderPage,
  });
  return {
    root,
    server,
    origin: `http://127.0.0.1:${server.address.port}`,
    transformedUrls,
  };
}

test('Vite transformIndexHtml injects development plugin tags into App Router HTML only', async () => {
  const runtime = await withFakeVite({
    renderPage: ({ component }) => new Response(
      `<!doctype html><html><head><title>AXRNET</title></head><body><main>${component}</main></body></html>`,
      { headers: { 'content-type': 'text/html; charset=utf-8', 'x-test-renderer': 'react' } },
    ),
    extraFiles: [['app/api/health/route.ts', 'export function GET() {}']],
  });
  try {
    const page = await fetch(runtime.origin);
    const html = await page.text();
    assert.match(html, /__vite_plugin_react_preamble_installed__/);
    assert.match(html, /<title>AXRNET<\/title>/);
    assert.equal(page.headers.get('x-test-renderer'), 'react');
    assert.deepEqual(runtime.transformedUrls, ['/']);

    const api = await fetch(`${runtime.origin}/api/health`);
    assert.deepEqual(await api.json(), { status: 'ok' });
    assert.deepEqual(runtime.transformedUrls, ['/'], 'JSON API responses must not pass through HTML transforms');
  } finally {
    await runtime.server.close();
    await rm(runtime.root, { recursive: true, force: true });
  }
});

test('Vite injects the React Refresh preamble into streaming HTML without buffering it', async () => {
  const runtime = await withFakeVite({
    renderPage: () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('<!doctype html><html><head>'));
        controller.enqueue(new TextEncoder().encode('<title>Stream</title></he'));
        controller.enqueue(new TextEncoder().encode('ad><body><main>streamed</main></body></html>'));
        controller.close();
      },
    }), {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-axrnet-render-mode': 'stream',
      },
    }),
  });
  try {
    const response = await fetch(runtime.origin);
    const html = await response.text();
    const preambleIndex = html.indexOf('__vite_plugin_react_preamble_installed__');
    const headEndIndex = html.toLowerCase().indexOf('</head>');
    assert.ok(preambleIndex >= 0, 'React Refresh preamble must be injected');
    assert.ok(preambleIndex < headEndIndex, 'React Refresh preamble must precede the closing head tag');
    assert.equal(response.headers.get('x-axrnet-render-mode'), 'stream');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(runtime.transformedUrls, ['/']);
  } finally {
    await runtime.server.close();
    await rm(runtime.root, { recursive: true, force: true });
  }
});
