import test from 'node:test';
import assert from 'node:assert/strict';
import { createServerActionHandler, createServerActionToken, invokeServerAction, ServerActionError } from '../packages/app/dist/actions.js';
import { createAppManifest, createAppRouter } from '../packages/app/dist/index.js';

const secret = 'axrnet-test-secret-must-be-at-least-32-bytes-long';
const fixedNow = () => 1_800_000_000_000;

function actionRequest(token, body = { actionId: 'counter.increment', input: { value: 2 }, token }, options = {}) {
  return new Request('https://site.example/__axrnet/action', {
    method: options.method ?? 'POST',
    headers: {
      origin: options.origin ?? 'https://site.example',
      'sec-fetch-site': options.fetchSite ?? 'same-origin',
      'content-type': options.contentType ?? 'application/json',
    },
    ...(options.method === 'GET' || options.method === 'HEAD' ? {} : { body: options.body ?? JSON.stringify(body) }),
  });
}

test('server action endpoint verifies signed action-bound token and invokes registered handler', async () => {
  const token = await createServerActionToken('counter.increment', secret, { now: fixedNow, expiresInSeconds: 120 });
  let contextSeen;
  const handler = createServerActionHandler({
    secret,
    now: fixedNow,
    actions: {
      'counter.increment': (input, context) => {
        contextSeen = context;
        return { value: input.value + 1 };
      },
    },
  });
  const response = await handler(actionRequest(token));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, data: { value: 3 } });
  assert.equal(contextSeen.actionId, 'counter.increment');
  assert.equal(contextSeen.url.origin, 'https://site.example');
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('server action endpoint rejects invalid method, origin, fetch metadata and content type', async () => {
  const token = await createServerActionToken('counter.increment', secret, { now: fixedNow });
  const handler = createServerActionHandler({ secret, now: fixedNow, actions: { 'counter.increment': () => 'ok' } });
  assert.equal((await handler(actionRequest(token, undefined, { method: 'GET' }))).status, 405);
  assert.equal((await handler(actionRequest(token, undefined, { origin: 'https://attacker.example' }))).status, 403);
  assert.equal((await handler(actionRequest(token, undefined, { fetchSite: 'cross-site' }))).status, 403);
  assert.equal((await handler(actionRequest(token, undefined, { contentType: 'text/plain' }))).status, 415);
  const noOrigin = new Request('https://site.example/__axrnet/action', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actionId: 'counter.increment', input: {}, token }) });
  assert.equal((await handler(noOrigin)).status, 403);
});

test('server action endpoint rejects expired, tampered, mismatched and unknown tokens', async () => {
  const token = await createServerActionToken('counter.increment', secret, { now: fixedNow, expiresInSeconds: 10 });
  const handler = createServerActionHandler({ secret, now: () => fixedNow() + 11_000, actions: { 'counter.increment': () => 'ok', 'counter.reset': () => 'ok' } });
  assert.equal((await handler(actionRequest(token))).status, 403);

  const valid = await createServerActionToken('counter.increment', secret, { now: fixedNow });
  const tampered = `${valid.slice(0, -1)}${valid.endsWith('a') ? 'b' : 'a'}`;
  const current = createServerActionHandler({ secret, now: fixedNow, actions: { 'counter.increment': () => 'ok', 'counter.reset': () => 'ok' } });
  assert.equal((await current(actionRequest(tampered))).status, 403);
  assert.equal((await current(actionRequest(valid, { actionId: 'counter.reset', input: {}, token: valid }))).status, 403);
  assert.equal((await current(actionRequest(valid, { actionId: 'missing.action', input: {}, token: valid }))).status, 404);
});

test('server action endpoint enforces body limit and hides handler exceptions', async () => {
  const token = await createServerActionToken('counter.increment', secret, { now: fixedNow });
  const handler = createServerActionHandler({ secret, now: fixedNow, maxBodyBytes: 1000, actions: { 'counter.increment': () => { throw new Error('database password leaked'); } } });
  const oversized = await handler(actionRequest(token, undefined, { body: JSON.stringify({ actionId: 'counter.increment', input: 'x'.repeat(5000), token }) }));
  assert.equal(oversized.status, 413);
  const failure = await handler(actionRequest(token));
  assert.equal(failure.status, 500);
  assert.doesNotMatch(await failure.text(), /database password/);
});

test('browser action invoker sends same-origin JSON and maps server errors', async () => {
  let captured;
  const value = await invokeServerAction({
    endpoint: '/__axrnet/action', actionId: 'counter.increment', input: { value: 1 }, token: 'signed',
    fetcher: async (url, init) => {
      captured = { url, init };
      return Response.json({ ok: true, data: 42 });
    },
  });
  assert.equal(value, 42);
  assert.equal(captured.url, '/__axrnet/action');
  assert.equal(captured.init.credentials, 'same-origin');
  assert.equal(captured.init.method, 'POST');

  await assert.rejects(() => invokeServerAction({
    actionId: 'counter.increment', input: {}, token: 'signed',
    fetcher: async () => Response.json({ error: { code: 'NO_PERMISSION', message: 'Forbidden' } }, { status: 403 }),
  }), (error) => error instanceof ServerActionError && error.code === 'NO_PERMISSION' && error.status === 403);
});

test('App Router mounts Server Actions on its dedicated endpoint', async () => {
  const token = await createServerActionToken('profile.update', secret, { now: fixedNow });
  const handle = createServerActionHandler({ secret, now: fixedNow, actions: { 'profile.update': (input) => input } });
  const router = createAppRouter({ manifest: createAppManifest(['app/page.tsx']), loadModule: async () => ({ default: 'page' }), serverActions: { handle } });
  const response = await router.fetch(actionRequest(token, { actionId: 'profile.update', input: { name: 'Ada' }, token }));
  assert.deepEqual(await response.json(), { ok: true, data: { name: 'Ada' } });
});


test('server action body reader stops streaming when the byte limit is exceeded', async () => {
  const token = await createServerActionToken('counter.increment', secret, { now: fixedNow });
  const handler = createServerActionHandler({
    secret,
    now: fixedNow,
    maxBodyBytes: 50,
    actions: { 'counter.increment': () => 'must not run' },
  });
  const chunks = [
    new TextEncoder().encode('a'.repeat(40)),
    new TextEncoder().encode('b'.repeat(20)),
    new TextEncoder().encode('c'.repeat(20)),
  ];
  let pulls = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      pulls += 1;
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const request = new Request('https://site.example/__axrnet/action', {
    method: 'POST',
    headers: {
      origin: 'https://site.example',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body,
    duplex: 'half',
  });
  const response = await handler(request);
  assert.equal(response.status, 413);
  assert.equal(pulls, 2, 'the third chunk must never be requested');
  assert.equal(cancelled, true, 'the oversized request stream must be cancelled');
});
