import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Container,
  createApp,
  createToken,
  DuplicateProviderError,
  CircularDependencyError,
  ScopedDependencyError,
} from '../packages/core/dist/index.js';

import { listen } from '../packages/node-adapter/index.mjs';

test('container supports singleton and transient lifetimes', () => {
  const container = new Container();
  const singletonToken = createToken('singleton');
  const transientToken = createToken('transient');
  let singletonCalls = 0;
  let transientCalls = 0;

  container.registerFactory(singletonToken, () => ({ id: ++singletonCalls }));
  container.registerFactory(transientToken, () => ({ id: ++transientCalls }), { lifetime: 'transient' });

  assert.equal(container.get(singletonToken), container.get(singletonToken));
  assert.notEqual(container.get(transientToken), container.get(transientToken));
  assert.equal(singletonCalls, 1);
  assert.equal(transientCalls, 2);
});

test('container reports duplicate and circular providers', () => {
  const container = new Container();
  const a = createToken('a');
  const b = createToken('b');

  container.registerValue(a, 1);
  assert.throws(() => container.registerValue(a, 2), DuplicateProviderError);

  container.registerFactory(b, (scope) => scope.get(b));
  assert.throws(() => container.get(b), CircularDependencyError);
});

test('singleton providers cannot capture request-scoped dependencies', () => {
  const container = new Container();
  const requestData = createToken('request-data');
  const service = createToken('singleton-service');

  container.registerScoped(requestData, () => ({ requestId: 'request-1' }));
  container.registerFactory(service, (scope) => ({ requestData: scope.get(requestData) }));

  assert.throws(() => container.get(service), ScopedDependencyError);
  container.clear();
});

test('router resolves route parameters and serializes JSON', async () => {
  const app = createApp({ environment: 'test' });
  app.get('/api/users/:id', (context) => ({ id: context.params.id }));

  const response = await app.fetch(new Request('http://localhost/api/users/42'));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  assert.deepEqual(await response.json(), { id: '42' });
  await app.close();
});

test('middleware runs in onion order and can set response headers', async () => {
  const app = createApp({ environment: 'test' });
  const order = [];

  app.use(async (context, next) => {
    order.push('before');
    const result = await next();
    order.push('after');
    context.setHeader('x-axrnet', 'middleware');
    return result;
  });
  app.get('/hello', () => {
    order.push('handler');
    return 'hello';
  });

  const response = await app.fetch(new Request('http://localhost/hello'));
  assert.equal(await response.text(), 'hello');
  assert.equal(response.headers.get('x-axrnet'), 'middleware');
  assert.deepEqual(order, ['before', 'handler', 'after']);
  await app.close();
});

test('router returns 404 and 405 responses', async () => {
  const app = createApp({ environment: 'test' });
  app.get('/only-get', () => ({ ok: true }));

  const missing = await app.fetch(new Request('http://localhost/missing'));
  const wrongMethod = await app.fetch(new Request('http://localhost/only-get', { method: 'POST' }));

  assert.equal(missing.status, 404);
  assert.equal(wrongMethod.status, 405);
  assert.match(wrongMethod.headers.get('allow') ?? '', /GET/);
  await app.close();
});

test('HEAD requests reuse GET routes but do not return a body', async () => {
  const app = createApp({ environment: 'test' });
  app.get('/head-check', () => 'body');

  const response = await app.fetch(new Request('http://localhost/head-check', { method: 'HEAD' }));
  assert.equal(response.status, 200);
  assert.equal(response.body, null);
  await app.close();
});

test('plugins register by dependency order and dispose in reverse order', async () => {
  const app = createApp({ environment: 'test' });
  const events = [];
  let pluginRouter;

  app.register({
    name: 'database',
    register() { events.push('database:register'); },
    onReady() { events.push('database:ready'); },
    dispose() { events.push('database:dispose'); },
  });
  app.register({
    name: 'users',
    dependencies: ['database'],
    register(context) {
      events.push('users:register');
      pluginRouter = context.router;
      context.router.get('/from-plugin', () => ({ plugin: 'users' }));
    },
    onReady() { events.push('users:ready'); },
    dispose() { events.push('users:dispose'); },
  });

  await app.ready();
  const pluginResponse = await app.fetch(new Request('http://localhost/from-plugin'));
  assert.deepEqual(await pluginResponse.json(), { plugin: 'users' });
  assert.throws(() => pluginRouter.get('/late-route', () => 'too late'), /Router is sealed/);
  assert.deepEqual(events, [
    'database:register',
    'users:register',
    'database:ready',
    'users:ready',
  ]);
  await app.close();
  assert.deepEqual(events.slice(-2), ['users:dispose', 'database:dispose']);
});

test('Node adapter serves a real HTTP request', async () => {
  const app = createApp({ environment: 'test' });
  app.get('/health', () => ({ status: 'ok' }));

  const server = await listen(app, { host: '127.0.0.1', port: 0 });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address.port}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
  } finally {
    await server.close();
    await app.close();
  }
});

test('production mode hides unexpected error details', async () => {
  const app = createApp({ environment: 'production' });
  app.get('/broken', () => {
    throw new Error('database password should never leak');
  });

  const response = await app.fetch(new Request('http://localhost/broken'));
  const body = await response.json();
  assert.equal(response.status, 500);
  assert.equal(body.error.message, 'Internal Server Error');
  assert.doesNotMatch(JSON.stringify(body), /database password/);
  await app.close();
});

test('plugin dependency cycles fail initialization', async () => {
  const app = createApp({ environment: 'test' });
  app.register(
    { name: 'alpha', dependencies: ['beta'], register() {} },
    { name: 'beta', dependencies: ['alpha'], register() {} },
  );

  await assert.rejects(() => app.ready(), /Circular plugin dependency/);
  await app.close();
});

test('Node adapter forwards request bodies to the application', async () => {
  const app = createApp({ environment: 'test' });
  app.post('/echo', async (context) => {
    return await context.request.json();
  });

  const server = await listen(app, { host: '127.0.0.1', port: 0 });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address.port}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hello: 'axrnet' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { hello: 'axrnet' });
  } finally {
    await server.close();
    await app.close();
  }
});


test('a plugin that fails during register is also disposed during rollback', async () => {
  const app = createApp({ environment: 'test' });
  let disposed = false;

  app.register({
    name: 'fragile-plugin',
    register() { throw new Error('startup failure'); },
    dispose() { disposed = true; },
  });

  await assert.rejects(() => app.ready(), /plugin initialization failed/i);
  assert.equal(disposed, true);
  await app.close();
});

test('route groups apply prefixes, inherited middleware and named URL generation', async () => {
  const app = createApp({ environment: 'test' });
  const calls = [];
  app.group('/api/v1', (routes) => {
    routes.get('/users/:userId', (context) => ({ id: context.params.userId }), {
      name: 'users.show', summary: 'Show a user', tags: ['Users'],
    });
  }, {
    namePrefix: 'api.',
    middleware: [async (_context, next) => { calls.push('group'); return next(); }],
  });
  assert.equal(app.url('api.users.show', { userId: 'user 42' }), '/api/v1/users/user%2042');
  const response = await app.fetch(new Request('http://localhost/api/v1/users/42'));
  assert.deepEqual(await response.json(), { id: '42' });
  assert.deepEqual(calls, ['group']);
  assert.equal(app.describeRoutes()[0].summary, 'Show a user');
  await app.close();
});

test('request scopes isolate scoped providers and expose request identifiers', async () => {
  const app = createApp({ environment: 'test' });
  const scoped = createToken('request-scoped');
  let created = 0;
  app.container.registerScoped(scoped, () => ({ id: ++created }));
  app.get('/scope', (context) => ({ first: context.container.get(scoped).id, second: context.container.get(scoped).id, requestId: context.requestId }));
  const first = await app.fetch(new Request('http://localhost/scope'));
  const firstBody = await first.json();
  const second = await app.fetch(new Request('http://localhost/scope'));
  const secondBody = await second.json();
  assert.equal(firstBody.first, firstBody.second);
  assert.notEqual(firstBody.first, secondBody.first);
  assert.equal(first.headers.get('x-request-id'), firstBody.requestId);
  await app.close();
});

test('automatic OPTIONS runs global middleware for CORS preflight', async () => {
  const { cors } = await import('../packages/security/dist/index.js');
  const app = createApp({ environment: 'test' });
  app.use(cors({ origins: ['https://app.example'], methods: ['GET', 'POST'], allowedHeaders: ['content-type'] }));
  app.get('/resource', () => ({ ok: true }));
  const response = await app.fetch(new Request('http://localhost/resource', {
    method: 'OPTIONS',
    headers: { origin: 'https://app.example', 'access-control-request-method': 'POST' },
  }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://app.example');
  assert.match(response.headers.get('allow') ?? '', /GET/);
  await app.close();
});


test('global middleware runs for 404 and 405 responses', async () => {
  const app = createApp({ environment: 'test' });
  const seen = [];
  app.use(async (context, next) => {
    seen.push(`${context.method} ${context.pathname}`);
    const response = await next();
    context.setHeader('x-global-middleware', 'applied');
    return response;
  });
  app.get('/only-get', () => 'ok');

  const missing = await app.fetch(new Request('http://localhost/not-found'));
  const wrongMethod = await app.fetch(new Request('http://localhost/only-get', { method: 'POST' }));
  assert.equal(missing.status, 404);
  assert.equal(wrongMethod.status, 405);
  assert.equal(missing.headers.get('x-global-middleware'), 'applied');
  assert.equal(wrongMethod.headers.get('x-global-middleware'), 'applied');
  assert.ok(missing.headers.get('x-request-id'));
  assert.match(wrongMethod.headers.get('allow') ?? '', /GET/);
  assert.deepEqual(seen, ['GET /not-found', 'POST /only-get']);
  await app.close();
});
