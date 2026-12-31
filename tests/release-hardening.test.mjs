import test from 'node:test';
import assert from 'node:assert/strict';
import { MetricsRegistry, createPrometheusEndpoint } from '../packages/observability/dist/index.js';
import { MemoryQueue, Queue, QueueWorker } from '../packages/queue/dist/index.js';
import { generateTotpCode, verifyTotpCode, totpProvisioningUri, generateRecoveryCodes, hashRecoveryCode, consumeRecoveryCode } from '../packages/auth/dist/index.js';
import { createVuePageRenderer, hydrateVueRoute } from '../packages/vue/index.mjs';
import { createSveltePageRenderer, hydrateSvelteRoute } from '../packages/svelte/index.mjs';
import { createAppManifest } from '../packages/app/dist/index.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('QueueWorker processes jobs with bounded concurrency and drains on stop', async () => {
  const backend = new MemoryQueue();
  const queue = new Queue(backend);
  await Promise.all([queue.dispatch('sum', 1), queue.dispatch('sum', 2), queue.dispatch('sum', 3)]);
  const output = [];
  const worker = new QueueWorker(queue, { concurrency: 2, pollIntervalMs: 10 });
  worker.start({ sum: async (value) => { await sleep(5); output.push(value); } });
  const started = Date.now();
  while (output.length < 3 && Date.now() - started < 1000) await sleep(10);
  await worker.stop();
  assert.deepEqual(output.sort(), [1, 2, 3]);
  assert.equal(worker.status().state, 'stopped');
  assert.equal(worker.status().processed, 3);
});

test('QueueWorker waits for active handlers during graceful shutdown', async () => {
  const queue = new Queue(new MemoryQueue());
  await queue.dispatch('slow', {});
  let release;
  let startedResolve;
  const started = new Promise((resolve) => { startedResolve = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const worker = new QueueWorker(queue, { pollIntervalMs: 10 });
  worker.start({ slow: async () => { startedResolve(); await gate; } });
  await started;
  let stopped = false;
  const stopping = worker.stop().then(() => { stopped = true; });
  await sleep(20);
  assert.equal(stopped, false);
  release();
  await stopping;
  assert.equal(stopped, true);
});

test('Prometheus exporter renders counters, gauges, histograms and protects endpoint', async () => {
  const registry = new MetricsRegistry();
  registry.increment('http_requests_total', 2, { method: 'GET', path: '/docs' });
  registry.gauge('active_connections', 3);
  registry.observe('http_request_duration_seconds', 0.02, { method: 'GET' }, [0.01, 0.05, 0.1]);
  const text = registry.toPrometheus();
  assert.match(text, /http_requests_total\{method="GET",path="\/docs"\} 2/);
  assert.match(text, /active_connections 3/);
  assert.match(text, /http_request_duration_seconds_bucket\{le="0\.05",method="GET"\} 1/);
  assert.match(text, /http_request_duration_seconds_count\{method="GET"\} 1/);
  const endpoint = createPrometheusEndpoint(registry, { authorize: (request) => request.headers.get('x-metrics-key') === 'secret' });
  assert.equal((await endpoint.fetch(new Request('http://localhost/metrics'))).status, 403);
  const response = await endpoint.fetch(new Request('http://localhost/metrics', { headers: { 'x-metrics-key': 'secret' } }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/plain/);
});

test('stateless TOTP helper follows RFC 6238 vectors but does not provide replay protection', async () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(await generateTotpCode(secret, 59_000, { digits: 8 }), '94287082');
  assert.equal(await generateTotpCode(secret, 59_000, { digits: 6 }), '287082');
  assert.equal(await verifyTotpCode(secret, '287082', { at: 59_000, window: 0 }), true);
  assert.equal(await verifyTotpCode(secret, '287083', { at: 59_000, window: 0 }), false);
  assert.match(totpProvisioningUri({ issuer: 'AXRNET', account: 'admin@example.com', secret }), /^otpauth:\/\/totp\//);
});

test('TOTP recovery codes are generated, hashed and consumed once', async () => {
  const codes = generateRecoveryCodes(4);
  assert.equal(codes.length, 4);
  const hashes = await Promise.all(codes.map(hashRecoveryCode));
  const remaining = await consumeRecoveryCode(codes[0], hashes);
  assert.equal(remaining.length, 3);
  assert.equal(await consumeRecoveryCode(codes[0], remaining), undefined);
});

test('Vue adapter renders layouts and hydrates the matching route', async () => {
  const manifest = createAppManifest(['app/layout.ts', 'app/page.ts']);
  const component = { name: 'Page' }; const layout = { name: 'Layout' };
  const h = (type, props, children) => ({ type, props, children });
  const renderer = createVuePageRenderer({ createSSRApp: (root) => root, h, renderToString: async (app) => JSON.stringify(app.render()), documentLanguage: 'en' });
  const context = { request: new Request('http://localhost/'), url: new URL('http://localhost/'), params: {}, method: 'GET' };
  const response = await renderer({ route: manifest.routes[0], component, layouts: [layout], props: { id: 1 }, metadata: { title: 'Vue page' }, context });
  const html = await response.text();
  assert.match(html, /<title>Vue page<\/title>/);
  assert.match(html, /Layout/);
  let mounted = false;
  await hydrateVueRoute({ manifest, pathname: '/', container: {}, props: {}, h, createSSRApp: (root) => ({ mount: () => { mounted = Boolean(root.render()); } }), loadModule: async (file) => file.endsWith('layout.ts') ? { default: layout } : { default: component } });
  assert.equal(mounted, true);
});

test('Svelte adapter supports SSR and injected layout composition plus hydration', async () => {
  const manifest = createAppManifest(['app/layout.ts', 'app/page.ts']);
  const page = { name: 'Page' }; const layout = { name: 'Layout' };
  const renderer = createSveltePageRenderer({
    render: (component, { props }) => ({ body: `<main>${component.name}:${props.id}</main>`, head: '<meta name="x-test" content="ok">' }),
    composePage: ({ page: child, layouts, props }) => ({ component: { name: layouts.map((item) => item.name).join('+') + '+' + child.name }, props }),
  });
  const context = { request: new Request('http://localhost/'), url: new URL('http://localhost/'), params: {}, method: 'GET' };
  const response = await renderer({ route: manifest.routes[0], component: page, layouts: [layout], props: { id: 7 }, metadata: {}, context });
  assert.match(await response.text(), /Layout\+Page:7/);
  let hydrated = false;
  await hydrateSvelteRoute({ manifest, pathname: '/', container: {}, props: { id: 7 }, hydrate: (component, options) => { hydrated = component.name === 'Layout+Page' && options.props.id === 7; }, composePage: ({ page: child, layouts, props }) => ({ component: { name: layouts.map((item) => item.name).join('+') + '+' + child.name }, props }), loadModule: async (file) => file.endsWith('layout.ts') ? { default: layout } : { default: page } });
  assert.equal(hydrated, true);
});

test('account tokens are purpose-bound, expire and can only be consumed once', async () => {
  const { AccountTokenManager, MemoryAccountTokenStore } = await import('../packages/auth/dist/index.js');
  let now = 10_000;
  const manager = new AccountTokenManager(new MemoryAccountTokenStore(), { now: () => now, ttlMs: 60_000 });
  const first = await manager.issue('user-1', 'password-reset');
  assert.equal(await manager.consume(first.token, 'email-verification'), undefined);
  assert.equal(await manager.consume(first.token, 'password-reset'), 'user-1');
  assert.equal(await manager.consume(first.token, 'password-reset'), undefined);
  const second = await manager.issue('user-1', 'email-verification');
  now += 61_000;
  assert.equal(await manager.consume(second.token, 'email-verification'), undefined);
  assert.equal(await manager.deleteExpired(), 0);
});

test('issuing a new account token invalidates the previous token for the same subject and purpose', async () => {
  const { AccountTokenManager, MemoryAccountTokenStore } = await import('../packages/auth/dist/index.js');
  let count = 0;
  const store = new MemoryAccountTokenStore();
  const manager = new AccountTokenManager(store, { createToken: () => `token-${String(++count).padStart(40, '0')}` });
  const oldToken = await manager.issue('user-2', 'password-reset');
  const newToken = await manager.issue('user-2', 'password-reset');
  assert.equal(await manager.consume(oldToken.token, 'password-reset'), undefined);
  assert.equal(await manager.consume(newToken.token, 'password-reset'), 'user-2');
});

test('Redis session store serializes records and applies expiry TTL', async () => {
  const { RedisSessionStore } = await import('../packages/auth/dist/index.js');
  const data = new Map();
  const optionsSeen = [];
  const client = {
    async get(key) { return data.get(key) ?? null; },
    async set(key, value, options) { data.set(key, value); optionsSeen.push(options); },
    async del(key) { return data.delete(key) ? 1 : 0; },
  };
  let now = 1000;
  const store = new RedisSessionStore(client, { prefix: 'test:sessions:', now: () => now });
  const record = { idHash: 'a'.repeat(43), principal: { id: 'user-1' }, data: { theme: 'dark' }, createdAt: now, expiresAt: now + 30_000 };
  await store.set(record);
  assert.deepEqual(await store.get(record.idHash), record);
  assert.deepEqual(optionsSeen[0], { PX: 30_000 });
  now += 31_000;
  assert.equal(await store.get(record.idHash), undefined);
});

test('Argon2id adapter validates parameters and delegates to the injected runtime', async () => {
  const { createArgon2idPasswordHasher } = await import('../packages/auth/dist/index.js');
  const calls = [];
  const runtime = {
    argon2id: 2,
    async hash(password, options) { calls.push({ password, options }); return '$argon2id$v=19$mock'; },
    async verify(encoded, password) { return encoded === '$argon2id$v=19$mock' && password === 'correct horse battery staple'; },
  };
  const hasher = createArgon2idPasswordHasher(runtime);
  const encoded = await hasher.hash('correct horse battery staple');
  assert.match(encoded, /^\$argon2id\$/);
  assert.equal(calls[0].options.memoryCost, 19_456);
  assert.equal(await hasher.verify('correct horse battery staple', encoded), true);
  assert.equal(await hasher.verify('wrong password', encoded), false);
  assert.throws(() => createArgon2idPasswordHasher(runtime, { memoryCost: 1024 }), /memoryCost/);
});
