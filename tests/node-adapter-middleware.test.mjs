import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeServer, staticFiles } from '../packages/node-adapter/index.mjs';

test('Node adapter executes Connect middleware before the Fetch application', async () => {
  const app = { fetch: async () => Response.json({ source: 'application' }) };
  const adapter = createNodeServer(app, { host: '127.0.0.1', port: 0 });
  let middlewareCalled = false;
  adapter.useMiddleware((_request, _response, next) => { middlewareCalled = true; next(); });
  const server = await adapter.listen();
  try {
    const response = await fetch(`http://127.0.0.1:${server.address.port}/probe`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { source: 'application' });
    assert.equal(middlewareCalled, true);
  } finally { await server.close(); }
});

test('static file middleware serves GET and HEAD and supports ETag revalidation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axrnet-static-'));
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'assets', 'app.js'), 'console.log("AXRNET")', 'utf8');
  await writeFile(join(root, '.secret'), 'do not serve', 'utf8');
  const adapter = createNodeServer({ fetch: async () => new Response('app fallback', { status: 404 }) }, { host: '127.0.0.1', port: 0 });
  adapter.useMiddleware(staticFiles({ root, immutable: true }));
  const server = await adapter.listen();
  try {
    const url = `http://127.0.0.1:${server.address.port}/assets/app.js`;
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.match(response.headers.get('cache-control'), /immutable/);
    const etag = response.headers.get('etag');
    assert.match(await response.text(), /AXRNET/);

    const head = await fetch(url, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');

    const notModified = await fetch(url, { headers: { 'if-none-match': etag } });
    assert.equal(notModified.status, 304);
    const dotfile = await fetch(`http://127.0.0.1:${server.address.port}/.secret`);
    assert.equal(dotfile.status, 404);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
