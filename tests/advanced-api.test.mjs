import test from 'node:test';
import assert from 'node:assert/strict';
import { startAdvancedApi } from '../examples/advanced-api/server.mjs';

test('advanced API wires route groups, request logging, CORS and OpenAPI together', async () => {
  const server = await startAdvancedApi({ host: '127.0.0.1', port: 0 });
  const origin = `http://127.0.0.1:${server.address.port}`;
  try {
    const health = await fetch(`${origin}/api/v1/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(health.headers.get('x-request-id'));
    assert.deepEqual(await health.json(), { status: 'ok', service: 'axrnet-advanced-api' });

    const user = await fetch(`${origin}/api/v1/users/42`);
    assert.deepEqual(await user.json(), { id: '42', framework: 'AXRNET' });

    const preflight = await fetch(`${origin}/api/v1/health`, {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'GET' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173');

    const docs = await fetch(`${origin}/openapi.json`).then((response) => response.json());
    assert.equal(docs.info.version, '0.9.7');
    assert.ok(docs.paths['/api/v1/users/{id}'].get);
  } finally { await server.close(); }
});
