import test from 'node:test';
import assert from 'node:assert/strict';
import { startAppRouterExample } from '../examples/app-router/server.mjs';
import { scanAppDirectory } from '../packages/node-adapter/index.mjs';

 test('node adapter scans an app directory and the full example serves pages and API routes', async () => {
  const files = await scanAppDirectory('examples/app-router/app');
  assert.ok(files.includes('app/page.mjs'));
  assert.ok(files.includes('app/api/health/route.mjs'));

  const server = await startAppRouterExample({ port: 0 });
  const origin = `http://127.0.0.1:${server.address.port}`;
  try {
    const home = await fetch(origin);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Welcome to AXRNET/);

    const about = await fetch(`${origin}/about`);
    assert.equal(about.status, 200);
    assert.match(await about.text(), /mission/);

    const blog = await fetch(`${origin}/blog/hello-world`);
    assert.equal(blog.status, 200);
    assert.match(await blog.text(), /hello-world/);

    const health = await fetch(`${origin}/api/health`).then((response) => response.json());
    assert.deepEqual(health, { status: 'ok', framework: 'AXRNET', version: '0.9.7' });
  } finally {
    await server.close();
  }
});
