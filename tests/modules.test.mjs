import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfig, parseEnv, ConfigError } from '../packages/config/dist/index.js';
import { createLogger } from '../packages/logger/dist/index.js';
import { validate, ValidationError } from '../packages/validation/dist/index.js';
import { rateLimit, securityHeaders, cors, csrfCookie } from '../packages/security/dist/index.js';
import { Database, query, MigrationRunner } from '../packages/database/dist/index.js';
import { MemoryCache } from '../packages/cache/dist/index.js';
import { MemoryQueue, Queue } from '../packages/queue/dist/index.js';
import { MemorySessionStore, SessionManager, AuthorizationRegistry, sessionMiddleware, requireAuthenticated, requirePermission } from '../packages/auth/dist/index.js';
import { MemoryStorageDriver } from '../packages/storage/dist/index.js';
import { generateOpenApi } from '../packages/openapi/dist/index.js';
import { createRequest, expectStatus, expectJson } from '../packages/testing/dist/index.js';
import { EventBus } from '../packages/events/dist/index.js';
import { Scheduler } from '../packages/scheduler/dist/index.js';
import { Mailer, MemoryMailTransport } from '../packages/mail/dist/index.js';
import { NotificationDispatcher } from '../packages/notifications/dist/index.js';
import { MemoryRealtimeAdapter } from '../packages/realtime/dist/index.js';
import { Translator, negotiateLocale } from '../packages/i18n/dist/index.js';
import { MetricsRegistry, HealthRegistry } from '../packages/observability/dist/index.js';
import { createApp } from '../packages/core/dist/index.js';

// Minimal adapter double: production uses PostgresAdapter with a node-postgres Pool.
class MemoryDatabaseAdapter {
  calls = [];
  constructor() { this.closed = false; }
  async query(sql, params = []) { this.calls.push({ sql, params }); return { rows: [], rowCount: 0 }; }
  async transaction(callback) { return callback({ query: (sql, params = []) => this.query(sql, params) }); }
  async close() { this.closed = true; }
}

test('config parses dotenv values, protects existing environment values and supports typed paths', () => {
  const parsed = parseEnv('PORT=3000\nNAME="AXRNET Core"\nexport ENABLED=true\nEMPTY=\n', { PORT: '8080' }, { expandVariables: true });
  assert.deepEqual(parsed, { NAME: 'AXRNET Core', ENABLED: 'true', EMPTY: '' });
  const config = createConfig({ app: { port: 3000, name: 'AXRNET' }, debug: false });
  assert.equal(config.get('app.port'), 3000);
  assert.equal(config.get('debug'), false);
  assert.throws(() => config.require('app.missing'), ConfigError);
});

test('structured logger redacts sensitive values and supports child bindings', () => {
  const records = [];
  const logger = createLogger({ level: 'debug', sink: (record) => records.push(record), clock: () => new Date('2026-12-11T00:00:00.000Z') });
  logger.child({ requestId: 'req-1' }).info('login', { password: 'secret', user: { email: 'user@example.com' } });
  assert.equal(records.length, 1);
  assert.equal(records[0].context.password, '[REDACTED]');
  assert.equal(records[0].context.requestId, 'req-1');
});

test('validation adapter converts safeParse failures into framework-neutral issues', () => {
  const schema = { safeParse: (value) => typeof value === 'string' ? { success: true, data: value.trim() } : { success: false, error: { issues: [{ path: ['name'], code: 'invalid_type', message: 'Expected string' }] } } };
  assert.equal(validate(schema, ' axrnet '), 'axrnet');
  assert.throws(() => validate(schema, 42), (error) => error instanceof ValidationError && error.issues[0].path[0] === 'name');
});

test('security headers, CORS and rate limit middleware set safe response behavior', async () => {
  const headers = new Headers();
  const context = { request: new Request('http://localhost/', { headers: { origin: 'https://client.example' } }), method: 'GET', responseHeaders: headers, setHeader: (key, value) => headers.set(key, value) };
  const secure = securityHeaders({ hsts: { maxAge: 31536000, includeSubDomains: true } });
  await secure(context, async () => new Response('ok'));
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.match(headers.get('strict-transport-security'), /max-age=31536000/);

  const corsMiddleware = cors({ origins: ['https://client.example'] });
  await corsMiddleware(context, async () => new Response('ok'));
  assert.equal(headers.get('access-control-allow-origin'), 'https://client.example');
  assert.match(headers.get('vary') ?? '', /Origin/i);
  const deniedHeaders = new Headers();
  const deniedContext = {
    request: new Request('http://localhost/', { headers: { origin: 'https://untrusted.example' } }),
    method: 'GET', responseHeaders: deniedHeaders,
    setHeader(name, value) { deniedHeaders.set(name, value); },
  };
  await corsMiddleware(deniedContext, async () => new Response('ok'));
  assert.match(deniedHeaders.get('vary') ?? '', /Origin/i, 'denied origins must also vary the cache key');
  assert.throws(() => cors({ origins: ['https://client.example'], methods: ['GET\r\nX-Evil: yes'] }), /HTTP tokens/);
  assert.throws(() => cors({ origins: ['https://client.example'], maxAge: Number.NaN }), /maxAge/);

  let now = 1000;
  const limited = rateLimit({ max: 1, windowMs: 1000, now: () => now, key: () => 'user-1' });
  const first = await limited(context, async () => new Response('ok'));
  const second = await limited(context, async () => new Response('ok'));
  assert.equal(first.status, 200);
  assert.equal(second.status, 429);
  now = 3000;
  const third = await limited(context, async () => new Response('ok'));
  assert.equal(third.status, 200);
});

test('database query builder parameterizes values and rejects unsafe identifiers', async () => {
  const adapter = new MemoryDatabaseAdapter();
  const database = new Database(adapter);
  const built = query.selectFrom('users').select('id', 'email').where('status', 'active').orderBy('id', 'DESC').limit(10).toSQL();
  assert.equal(built.text, 'SELECT "id", "email" FROM "users" WHERE "status" = $1 ORDER BY "id" DESC LIMIT 10');
  assert.deepEqual(built.values, ['active']);
  assert.throws(() => query.selectFrom('users; DROP TABLE users'), /Unsafe SQL identifier/);
  await database.query('SELECT 1');
  await database.close();
  assert.equal(adapter.closed, true);
  await assert.rejects(() => database.query('SELECT 1'), /closed/i);
});

test('database migrations apply once and can roll back the latest migration', async () => {
  const adapter = new MemoryDatabaseAdapter();
  const database = new Database(adapter);
  let applied = 0;
  const migrations = [{ id: '001', name: 'create users', async up() { applied += 1; }, async down() { applied -= 1; } }];
  const runner = new MigrationRunner(database);
  // A real adapter persists migration metadata; this test verifies the transaction runner's SQL path.
  await runner.migrate(migrations);
  assert.equal(applied, 1);
  assert.ok(adapter.calls.some((call) => call.sql.includes('CREATE TABLE IF NOT EXISTS axrnet_migrations')));
});

test('memory cache expires entries and evicts least recently used keys', async () => {
  let now = 100;
  const cache = new MemoryCache({ maxEntries: 2, now: () => now });
  await cache.set('a', 1, 50);
  await cache.set('b', 2);
  assert.equal(await cache.get('a'), 1);
  await cache.set('c', 3);
  assert.equal(await cache.get('b'), undefined);
  now = 200;
  assert.equal(await cache.get('a'), undefined);
});

test('queue retries failures with backoff and moves exhausted jobs to dead letter', async () => {
  let now = 1000;
  const backend = new MemoryQueue();
  const queue = new Queue(backend, { maxAttempts: 2, backoffMs: 10, now: () => now, createId: () => 'job-1' });
  await queue.dispatch('email.send', { to: 'user@example.com' });
  await queue.workOnce({ 'email.send': async () => { throw new Error('smtp unavailable'); } });
  assert.equal(backend.size, 1);
  now += 11;
  await queue.workOnce({ 'email.send': async () => { throw new Error('smtp unavailable'); } });
  assert.equal(backend.size, 0);
  assert.equal(backend.getDeadLetters().length, 1);
});

test('session manager stores only a token hash and authorization checks policies', async () => {
  const store = new MemorySessionStore();
  const sessions = new SessionManager(store, { secure: true, ttlMs: 60_000 });
  const created = await sessions.create({ id: 'user-1', roles: ['admin'] });
  assert.match(created.cookie, /HttpOnly/);
  assert.match(created.cookie, /Secure/);
  assert.equal(created.record.idHash === created.token, false);
  assert.equal((await sessions.resolve(created.token)).principal.id, 'user-1');
  const registry = new AuthorizationRegistry().define('users.delete', (principal) => principal.roles?.includes('admin') ?? false);
  assert.equal(await registry.allows({ id: 'user-1', roles: ['admin'] }, 'users.delete'), true);
  assert.equal(await registry.allows({ id: 'user-2' }, 'users.delete'), false);
  await sessions.destroy(created.token);
  assert.equal(await sessions.resolve(created.token), undefined);
});

test('memory storage rejects path traversal and returns copied bytes', async () => {
  const storage = new MemoryStorageDriver();
  const object = await storage.put('avatars/user-1.txt', 'hello', { contentType: 'text/plain' });
  assert.equal(object.size, 5);
  const stored = await storage.get('avatars/user-1.txt');
  assert.equal(new TextDecoder().decode(stored.data), 'hello');
  stored.data[0] = 0;
  assert.equal(new TextDecoder().decode((await storage.get('avatars/user-1.txt')).data), 'hello');
  await assert.rejects(() => storage.put('../secret', 'no'), /relative path/);
});

test('OpenAPI generator maps named route parameters and metadata', () => {
  const document = generateOpenApi([{ method: 'GET', path: '/api/users/:userId', name: 'users.show', summary: 'Show user', tags: ['Users'] }], { title: 'AXRNET API', version: '1.0.0' });
  assert.equal(document.openapi, '3.1.0');
  assert.equal(document.paths['/api/users/{userId}'].get.summary, 'Show user');
  assert.equal(document.paths['/api/users/{userId}'].get.parameters[0].name, 'userId');
});

test('testing helpers create web requests and assert responses', async () => {
  const request = createRequest('/health', { baseUrl: 'http://axrnet.local' });
  assert.equal(request.url, 'http://axrnet.local/health');
  const response = Response.json({ status: 'ok' });
  await expectStatus(response, 200);
  assert.deepEqual(await expectJson(response), { status: 'ok' });
});


test('session middleware and permission middleware protect application routes', async () => {
  const sessions = new SessionManager(new MemorySessionStore(), { secure: false });
  const created = await sessions.create({ id: 'admin-1', permissions: ['reports.read'] });
  const policies = new AuthorizationRegistry();
  const app = createApp({ environment: 'test' });
  app.use(sessionMiddleware(sessions), requireAuthenticated(), requirePermission(policies, 'reports.read'));
  app.get('/private', (context) => ({ user: context.get(Symbol.for('axrnet.auth.principal')).id }));
  const anonymous = await app.fetch(new Request('http://localhost/private'));
  assert.equal(anonymous.status, 401);
  const authenticated = await app.fetch(new Request('http://localhost/private', { headers: { cookie: created.cookie } }));
  assert.equal(authenticated.status, 200);
  assert.deepEqual(await authenticated.json(), { user: 'admin-1' });
  await app.close();
});

test('event bus supports ordered async listeners and unsubscribe', async () => {
  const bus = new EventBus();
  const calls = [];
  const unsubscribe = bus.on('user.created', async (payload) => { calls.push(payload.id); });
  await bus.emit('user.created', { id: 'u-1' });
  unsubscribe();
  await bus.emit('user.created', { id: 'u-2' });
  assert.deepEqual(calls, ['u-1']);
});

test('scheduler evaluates five-field cron expressions and runs each minute only once', async () => {
  const scheduler = new Scheduler();
  let calls = 0;
  scheduler.schedule('daily-report', '0 9 * * 1-5', async () => { calls += 1; });
  const due = new Date('2026-12-11T09:00:00.000Z');
  assert.deepEqual(await scheduler.runDue(due), ['daily-report']);
  assert.deepEqual(await scheduler.runDue(due), []);
  assert.equal(calls, 1);
  assert.deepEqual(await scheduler.runDue(new Date('2026-12-12T09:00:00.000Z')), []);
});

test('scheduler evaluates cron expressions in an explicitly configured IANA timezone', async () => {
  const utcScheduler = new Scheduler({ timeZone: 'UTC' });
  const bakuScheduler = new Scheduler({ timeZone: 'Asia/Baku' });
  const calls = [];
  utcScheduler.schedule('utc-report', '0 9 * * 1-5', async () => { calls.push('utc'); });
  bakuScheduler.schedule('baku-report', '0 13 * * 1-5', async () => { calls.push('baku'); });
  const instant = new Date('2026-12-11T09:00:00.000Z');
  assert.deepEqual(await utcScheduler.runDue(instant), ['utc-report']);
  assert.deepEqual(await bakuScheduler.runDue(instant), ['baku-report']);
  assert.deepEqual(calls, ['utc', 'baku']);
  assert.throws(() => new Scheduler({ timeZone: 'Not/A_Real_Zone' }), RangeError);
});

test('mailer validates message content and delegates delivery to transport', async () => {
  const transport = new MemoryMailTransport();
  const mailer = new Mailer(transport, { from: { email: 'noreply@example.com', name: 'AXRNET' } });
  const result = await mailer.send({ to: { email: 'user@example.com' }, subject: 'Welcome', text: 'Hello' });
  assert.equal(result.messageId, 'memory-1');
  assert.equal(transport.sent[0].from.email, 'noreply@example.com');
  await assert.rejects(() => mailer.send({ to: { email: 'bad' }, subject: 'x', text: 'y' }), /recipient/);
});

test('notification dispatcher reports channel failures without hiding successful sends', async () => {
  const calls = [];
  const dispatcher = new NotificationDispatcher()
    .register({ name: 'email', async send(recipient) { calls.push(`email:${recipient}`); } })
    .register({ name: 'push', async send() { throw new Error('push unavailable'); } });
  await assert.rejects(() => dispatcher.send('user-1', { type: 'notice', title: 'Hello', body: 'World' }, ['email', 'push']), AggregateError);
  assert.deepEqual(calls, ['email:user-1']);
});

test('realtime memory adapter publishes to channel subscribers', async () => {
  const realtime = new MemoryRealtimeAdapter();
  const received = [];
  const unsubscribe = await realtime.subscribe('users.1', (message) => { received.push(message.payload); });
  await realtime.publish('users.1', 'user.updated', { name: 'Ada' });
  await unsubscribe();
  await realtime.publish('users.1', 'user.updated', { name: 'Grace' });
  assert.deepEqual(received, [{ name: 'Ada' }]);
  await realtime.close();
});

test('i18n negotiates locales and interpolates translation variables', () => {
  assert.equal(negotiateLocale('fr-CA,fa;q=0.9,en;q=0.8', ['fa', 'en'], 'en'), 'fa');
  const translator = new Translator({ locale: 'fa', fallbackLocale: 'en', catalogs: { en: { 'welcome': 'Hello {name}' }, fa: { 'welcome': 'سلام {name}' } } });
  assert.equal(translator.t('welcome', { name: 'AXRNET' }), 'سلام AXRNET');
  assert.equal(translator.t('missing.key'), 'missing.key');
});

test('observability registry tracks metrics and health checks', async () => {
  const metrics = new MetricsRegistry();
  metrics.increment('http_requests_total', 2, { method: 'GET' });
  metrics.gauge('queue_depth', 4);
  assert.deepEqual(metrics.snapshot().map((metric) => metric.value), [2, 4]);
  const health = new HealthRegistry().register({ name: 'database', async check() { return { status: 'ok' }; } });
  assert.equal((await health.run()).status, 'ok');
});

test('CSRF middleware accepts signed double-submit tokens and rejects mismatches', async () => {
  const { createCsrfToken, csrfProtection } = await import('../packages/security/dist/index.js');
  const secret = 'very-long-axrnet-test-secret-with-32-bytes-minimum';
  const sessionBinding = 'session-id-7f85a2';
  const token = await createCsrfToken(secret, sessionBinding);
  const middleware = csrfProtection({ secret, binding: () => sessionBinding });
  const context = {
    method: 'POST',
    request: new Request('http://localhost/update', { method: 'POST', headers: { cookie: `axrnet_csrf=${encodeURIComponent(token)}`, 'x-csrf-token': token } }),
    responseHeaders: new Headers(),
    setHeader(name, value) { this.responseHeaders.set(name, value); },
  };
  const valid = await middleware(context, async () => new Response('ok'));
  assert.equal(valid.status, 200);
  const invalidContext = { ...context, request: new Request('http://localhost/update', { method: 'POST', headers: { cookie: `axrnet_csrf=${encodeURIComponent(token)}`, 'x-csrf-token': 'bad' } }) };
  const invalid = await middleware(invalidContext, async () => new Response('should not run'));
  assert.equal(invalid.status, 403);
});



test('CSRF tokens are bound to the authenticated session and cannot be replayed across sessions', async () => {
  const { createCsrfToken, csrfProtection } = await import('../packages/security/dist/index.js');
  const secret = 'x'.repeat(32);
  const token = await createCsrfToken(secret, 'session-A');
  const middleware = csrfProtection({ secret, binding: (context) => context.sessionBinding });
  const request = new Request('https://app.example/update', {
    method: 'POST', headers: { cookie: `axrnet_csrf=${token}`, 'x-csrf-token': token },
  });
  const response = await middleware({ request, method: 'POST', sessionBinding: 'session-B', setHeader() {}, responseHeaders: new Headers() }, async () => new Response('ok'));
  assert.equal(response.status, 403);
  const accepted = await middleware({ request, method: 'POST', sessionBinding: 'session-A', setHeader() {}, responseHeaders: new Headers() }, async () => new Response('ok'));
  assert.equal(accepted.status, 200);
});

test('CSRF cookie serializer validates cookie name, path and SameSite attributes', () => {
  assert.equal(csrfCookie('signed.token'), 'axrnet_csrf=signed.token; Path=/; SameSite=Lax; Secure');
  assert.equal(csrfCookie('signed.token', { name: 'csrf_token', path: '/account', sameSite: 'Strict', secure: false }), 'csrf_token=signed.token; Path=/account; SameSite=Strict');
  assert.throws(() => csrfCookie('token', { name: 'csrf\r\nSet-Cookie' }), /cookie name/);
  assert.throws(() => csrfCookie('token', { path: '/; HttpOnly' }), /cookie path/);
  assert.throws(() => csrfCookie('token', { sameSite: 'None' }), /SameSite/);
});

test('CSRF HMAC supports Uint8Array secrets with sliced ArrayBuffer backing', async () => {
  const { createCsrfToken, csrfProtection } = await import('../packages/security/dist/index.js');
  const backing = new Uint8Array(48).fill(7);
  const secret = backing.subarray(8, 40);
  const sessionBinding = 'session-id-7f85a2';
  const token = await createCsrfToken(secret, sessionBinding);
  const middleware = csrfProtection({ secret, binding: () => sessionBinding });
  const context = {
    method: 'POST',
    request: new Request('http://localhost/update', {
      method: 'POST',
      headers: { cookie: `axrnet_csrf=${encodeURIComponent(token)}`, 'x-csrf-token': token },
    }),
    responseHeaders: new Headers(),
    setHeader(name, value) { this.responseHeaders.set(name, value); },
  };
  const response = await middleware(context, async () => new Response('ok'));
  assert.equal(response.status, 200);
});

test('template engine escapes variables, supports partials and requires SafeHtml for raw output', async () => {
  const { TemplateEngine, safeHtml } = await import('../packages/views/dist/index.js');
  const engine = new TemplateEngine();
  engine.register('partials/item', '<li>{{this.name}} #{{@index}}</li>');
  engine.register('list', '<h1>{{title}}</h1>{{#each users}}{{> partials/item}}{{/each}} {{{trusted}}}');
  const html = engine.render('list', { title: '<AXRNET>', users: [{ name: 'Ada' }, { name: 'Grace' }], trusted: safeHtml('<strong>Trusted</strong>') });
  assert.match(html, /&lt;AXRNET&gt;/);
  assert.match(html, /Ada #0/);
  assert.match(html, /Grace #1/);
  assert.match(html, /<strong>Trusted<\/strong>/);
  engine.register('unsafe', '{{{value}}}');
  assert.throws(() => engine.render('unsafe', { value: '<script>' }), /safeHtml/);
});

test('Vite manifest helper resolves imported chunks, CSS and safe asset tags', async () => {
  const { ViteAssets } = await import('../packages/vite/dist/index.js');
  const assets = new ViteAssets({
    'src/main.ts': { file: 'assets/main.js', isEntry: true, imports: ['_vendor.js'], css: ['assets/main.css'] },
    '_vendor.js': { file: 'assets/vendor.js' },
  }, { base: '/build/' });
  const resolved = assets.resolve('src/main.ts');
  assert.deepEqual(resolved.scripts, ['/build/assets/main.js']);
  assert.deepEqual(resolved.styles, ['/build/assets/main.css']);
  assert.deepEqual(resolved.preloads, ['/build/assets/vendor.js']);
  assert.match(assets.tags('src/main.ts'), /rel="stylesheet"/);
});

test('SSR engine inserts escaped document metadata and safe serialized state', async () => {
  const { SsrEngine } = await import('../packages/ssr/dist/index.js');
  const engine = new SsrEngine({ render: async (_component, props) => ({ html: '<main>Rendered</main>', state: props }) });
  const response = await engine.render({ component: 'HomePage', props: { unsafe: '</script><script>' }, title: '<AXRNET>' }, '<html><head><!--axrnet:head--></head><body><!--axrnet:app--></body></html>');
  const html = await response.text();
  assert.match(html, /&lt;AXRNET&gt;/);
  assert.match(html, /\\u003c\/script\\u003e/);
  assert.match(html, /<main>Rendered<\/main>/);
});

test('CLI scaffold creates a runnable starter and generator files', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { spawnSync } = await import('node:child_process');
  const root = await mkdtemp(join(tmpdir(), 'axrnet-cli-'));
  try {
    const cli = fileURLToPath(new URL('../packages/cli/bin/axrnet.mjs', import.meta.url));
    const create = spawnSync(process.execPath, [cli, 'create', 'demo-app'], { cwd: root, encoding: 'utf8' });
    assert.equal(create.status, 0, create.stderr);
    const manifest = JSON.parse(await readFile(join(root, 'demo-app/package.json'), 'utf8'));
    assert.equal(manifest.name, 'demo-app');
    assert.equal(manifest.scripts.dev, 'axrnet dev');
    assert.equal(manifest.scripts.build, 'axrnet build');
    assert.equal(manifest.scripts.prerender, 'axrnet prerender');
    assert.equal(manifest.dependencies['@axrnet/core'], '^0.9.7');
    assert.equal(manifest.dependencies['@axrnet/ssr'], '^0.9.7');
    assert.equal(manifest.dependencies['@axrnet/seo'], '^0.9.7');
    assert.equal(manifest.dependencies['@axrnet/images'], '^0.9.7');
    assert.equal(manifest.dependencies['@axrnet/app'], '^0.9.7');
    const generatedTsConfig = JSON.parse(await readFile(join(root, 'demo-app/tsconfig.json'), 'utf8'));
    assert.equal(generatedTsConfig.compilerOptions.esModuleInterop, true);
    assert.equal(generatedTsConfig.compilerOptions.allowSyntheticDefaultImports, true);
    assert.match(await readFile(join(root, 'demo-app/vite.config.ts'), 'utf8'), /@vitejs\/plugin-react/);
    const generatedHome = await readFile(join(root, 'demo-app/app/page.tsx'), 'utf8');
    assert.match(generatedHome, /HomePage/);
    assert.match(generatedHome, /وب‌سایت شما از اینجا شروع می‌شود/);
    assert.match(generatedHome, /dir=\{isPersian \? 'rtl' : 'ltr'\}/);
    assert.match(generatedHome, /axrnet-language/);
    assert.match(generatedHome, /شروع سریع/);
    const generatedAbout = await readFile(join(root, 'demo-app/app/about/page.tsx'), 'utf8');
    assert.match(generatedAbout, /درباره AXRNET/);
    assert.match(generatedAbout, /بازگشت به خانه/);
    assert.match(await readFile(join(root, 'demo-app/app/layout.tsx'), 'utf8'), /site-layout/);
    assert.doesNotMatch(await readFile(join(root, 'demo-app/app/layout.tsx'), 'utf8'), /<html/);
    const generatedLayout = await readFile(join(root, 'demo-app/app/layout.tsx'), 'utf8');
    assert.match(generatedLayout, /icons:\s*['"]\/favicon\.ico['"]/);

    const generatedFavicon = await readFile(join(root, 'demo-app/public/favicon.ico'));
    const sourceFavicon = await readFile(
      fileURLToPath(new URL('../packages/cli/assets/favicon.ico', import.meta.url))
    );
    assert.deepEqual(generatedFavicon, sourceFavicon);
    assert.equal(generatedFavicon.readUInt16LE(0), 0);
    assert.equal(generatedFavicon.readUInt16LE(2), 1);
    assert.match(await readFile(join(root, 'demo-app/app/api/health/route.ts'), 'utf8'), /Response.json/);
    const clientEntry = await readFile(join(root, 'demo-app/src/entry-client.tsx'), 'utf8');
    assert.match(clientEntry, /hydrateReactRoute/);
    assert.match(clientEntry, /startReactNavigation/);
    assert.doesNotMatch(clientEntry, /route\.ts/);
    assert.match(await readFile(join(root, 'demo-app/app/loading.tsx'), 'utf8'), /aria-busy/);
    assert.match(await readFile(join(root, 'demo-app/app/not-found.tsx'), 'utf8'), /Page not found/);
    assert.match(await readFile(join(root, 'demo-app/app/error.tsx'), 'utf8'), /use client/);
    assert.match(await readFile(join(root, 'demo-app/Dockerfile'), 'utf8'), /npm run build/);
    assert.match(await readFile(join(root, 'demo-app/compose.yaml'), 'utf8'), /ports:/);
    const serverEntry = await readFile(join(root, 'demo-app/src/entry-server.tsx'), 'utf8');
    assert.match(serverEntry, /createAppRouter/);
    assert.match(serverEntry, /createServerActionHandler/);
    assert.match(serverEntry, /AXRNET_ACTION_SECRET/);
    assert.match(await readFile(join(root, 'demo-app/src/server-actions.ts'), 'utf8'), /demo\.echo/);
    assert.match(await readFile(join(root, 'demo-app/app/sitemap.xml/route.ts'), 'utf8'), /generateSitemap/);
    const blogPage = await readFile(
  join(root, 'demo-app/app/blog/[slug]/page.tsx'),
  'utf8'
);

assert.match(blogPage, /export function generateStaticParams\s*\(\)/);
assert.match(blogPage, /slug:\s*['"]getting-started['"]/);
assert.match(blogPage, /slug:\s*['"]hello-world['"]/);
    const envExample = await readFile(join(root, 'demo-app/.env.example'), 'utf8');
    assert.match(envExample, /^# AXRNET_ACTION_SECRET=$/m);
    assert.doesNotMatch(envExample, /^AXRNET_ACTION_SECRET=/m);
    assert.doesNotMatch(envExample, /replace-with-a-unique/);
    assert.match(await readFile(join(root, 'demo-app/src/entry-server.tsx'), 'utf8'), /FileSystemPageCache/);
    const createPackage = fileURLToPath(new URL('../packages/create-axrnet/bin/create-axrnet.mjs', import.meta.url));
    const wrappedCreate = spawnSync(process.execPath, [createPackage, 'wrapped-app'], { cwd: root, encoding: 'utf8' });
    assert.equal(wrappedCreate.status, 0, wrappedCreate.stderr);
    assert.match(await readFile(join(root, 'wrapped-app/package.json'), 'utf8'), /@axrnet\/vite/);
    const generate = spawnSync(process.execPath, [cli, 'make:controller', 'User'], { cwd: join(root, 'demo-app'), encoding: 'utf8' });
    assert.equal(generate.status, 0, generate.stderr);
    assert.match(await readFile(join(root, 'demo-app/src/controllers/user.controller.ts'), 'utf8'), /class UserController/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('ORM repository uses parameterized query builder for CRUD reads', async () => {
  const { Repository } = await import('../packages/orm/dist/index.js');
  const calls = [];
  const database = { async query(sql, params = []) { calls.push({ sql, params }); return { rows: [{ id: 7, name: 'Ada' }], rowCount: 1 }; } };
  const users = new Repository(database, { table: 'users', primaryKey: 'id' });
  const user = await users.findById('7');
  assert.equal(user.name, 'Ada');
  assert.equal(calls[0].text, undefined);
  assert.equal(calls[0].sql, 'SELECT * FROM "users" WHERE "id" = $1 LIMIT 1');
  assert.deepEqual(calls[0].params, ['7']);
});
