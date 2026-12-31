import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Database, mysqlDialect, postgresDialect } from '../packages/database/dist/index.js';
import { DatabaseSessionStore, Pbkdf2PasswordHasher, SessionManager } from '../packages/auth/dist/index.js';
import { RedisCache } from '../packages/cache/dist/index.js';
import { SqlQueueBackend, Queue } from '../packages/queue/dist/index.js';
import { FileSystemStorageDriver, S3StorageDriver } from '../packages/storage/dist/index.js';
import { NodemailerTransport, Mailer } from '../packages/mail/dist/index.js';
import { RedisSchedulerLock } from '../packages/scheduler/dist/index.js';
import { RedisPubSubRealtimeAdapter } from '../packages/realtime/dist/index.js';
import { RedisRateLimitStore, distributedRateLimit } from '../packages/security/dist/index.js';
import { Repository } from '../packages/orm/dist/index.js';

class RecordingDatabaseAdapter {
  dialect = postgresDialect;
  calls = [];
  rows = [];
  async query(sql, params = []) {
    this.calls.push({ sql, params });
    if (/SELECT id_hash, principal_json/.test(sql)) return { rows: this.rows.filter((row) => row.id_hash === params[0]), rowCount: 1 };
    if (/INSERT INTO [`\"]?axrnet_sessions/.test(sql)) {
      const [id_hash, principal_json, data_json, created_at, expires_at] = params;
      this.rows = this.rows.filter((row) => row.id_hash !== id_hash);
      this.rows.push({ id_hash, principal_json, data_json, created_at, expires_at });
      return { rows: [], rowCount: 1 };
    }
    if (/DELETE FROM [`\"]?axrnet_sessions/.test(sql)) {
      if (/expires_at <=/.test(sql)) { const before = this.rows.length; this.rows = this.rows.filter((row) => Number(row.expires_at) > Number(params[0])); return { rows: [], rowCount: before - this.rows.length }; }
      const before = this.rows.length; this.rows = this.rows.filter((row) => row.id_hash !== params[0]); return { rows: [], rowCount: before - this.rows.length };
    }
    return { rows: [], rowCount: 0 };
  }
  async transaction(callback) { return callback({ dialect: this.dialect, query: (sql, params = []) => this.query(sql, params) }); }
  async close() {}
}

test('PBKDF2 password hasher produces salted hashes and verifies credentials', async () => {
  const hasher = new Pbkdf2PasswordHasher({ iterations: 100_000 });
  const first = await hasher.hash('correct horse battery staple');
  const second = await hasher.hash('correct horse battery staple');
  assert.match(first, /^\$axrnet\$pbkdf2-sha256\$100000\$/);
  assert.notEqual(first, second, 'independent hashes must use unique salts');
  assert.equal(await hasher.verify('correct horse battery staple', first), true);
  assert.equal(await hasher.verify('wrong password', first), false);
  assert.equal(await hasher.verify('correct horse battery staple', '$unsupported$format'), false);
});

test('database session store persists hashed session records and supports SessionManager', async () => {
  const adapter = new RecordingDatabaseAdapter();
  const database = new Database(adapter);
  const store = new DatabaseSessionStore(database);
  const manager = new SessionManager(store, { secure: false, ttlMs: 60_000 });
  const created = await manager.create({ id: 'user-7', roles: ['admin'] }, { locale: 'fa' });
  const restored = await manager.resolve(created.token);
  assert.equal(restored.principal.id, 'user-7');
  assert.equal(restored.data.locale, 'fa');
  assert.notEqual(adapter.rows[0].id_hash, created.token);
  const rotated = await manager.rotate(created.token, { id: 'user-7', roles: ['owner'] });
  assert.ok(rotated);
  assert.equal(await manager.resolve(created.token), undefined, 'old session token must stop working after rotation');
  assert.equal((await manager.resolve(rotated.token)).principal.roles[0], 'owner');
  assert.equal(await store.deleteExpired(Date.now() + 120_000), 1);
  assert.equal(await manager.resolve(rotated.token), undefined, 'expired persistent sessions should be removed');
  assert.ok(adapter.calls.some((call) => call.sql.includes('CREATE TABLE IF NOT EXISTS')) && adapter.calls.some((call) => call.sql.includes('axrnet_sessions')));
});

test('MySQL session store uses MySQL upsert semantics', async () => {
  const calls = [];
  const adapter = {
    dialect: mysqlDialect,
    async query(sql, params = []) { calls.push({ sql, params }); return { rows: [], rowCount: 1 }; },
    async transaction(callback) { return callback({ dialect: mysqlDialect, query: (sql, params = []) => this.query(sql, params) }); },
    async close() {},
  };
  const store = new DatabaseSessionStore(new Database(adapter));
  await store.set({ idHash: 'hash', principal: { id: 'user-1' }, data: {}, createdAt: 1, expiresAt: 2 });
  assert.ok(calls.some((call) => call.sql.includes('ON DUPLICATE KEY UPDATE')));
});

test('Redis cache namespaces keys, applies TTL and clears only its own prefix', async () => {
  const values = new Map();
  const client = {
    async get(key) { return values.get(key) ?? null; },
    async set(key, value, options) { values.set(key, value); if (options?.PX) values.set(`${key}:ttl`, String(options.PX)); return 'OK'; },
    async del(key) { return values.delete(key) ? 1 : 0; },
    async *scanIterator({ MATCH }) { const prefix = MATCH.replace(/\\\*/g, '*').slice(0, -1); for (const key of values.keys()) if (!key.endsWith(':ttl') && key.startsWith(prefix)) yield key; },
    async mDel(keys) { let removed = 0; for (const key of keys) if (values.delete(key)) removed += 1; return removed; },
  };
  const cache = new RedisCache(client, { prefix: 'test:cache:' });
  await cache.set('user:1', { name: 'Ada' }, 5000);
  assert.deepEqual(await cache.get('user:1'), { name: 'Ada' });
  assert.equal(values.get('test:cache:user:1:ttl'), '5000');
  await client.set('other:key', 'keep');
  await cache.clear();
  assert.equal(await cache.get('user:1'), undefined);
  assert.equal(await client.get('other:key'), 'keep');
});

test('SQL queue persists jobs and reserves them in a transaction with SKIP LOCKED', async () => {
  const adapter = new RecordingDatabaseAdapter();
  let jobRow;
  const originalQuery = adapter.query.bind(adapter);
  adapter.query = async (sql, params = []) => {
    adapter.calls.push({ sql, params });
    if (/INSERT INTO [`\"]?axrnet_jobs/.test(sql)) {
      jobRow = { id: params[0], name: params[1], payload: params[2], attempts: params[3], max_attempts: params[4], available_at: params[5], created_at: params[6] };
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT id, name, payload/.test(sql)) return { rows: jobRow ? [jobRow] : [], rowCount: jobRow ? 1 : 0 };
    if (/UPDATE .*axrnet_jobs/.test(sql) || /DELETE FROM .*axrnet_jobs/.test(sql)) return { rows: [], rowCount: 1 };
    return originalQuery(sql, params);
  };
  adapter.transaction = async (callback) => callback({ dialect: postgresDialect, query: (sql, params = []) => adapter.query(sql, params) });
  const database = new Database(adapter);
  let now = 10_000;
  const backend = new SqlQueueBackend(database, { now: () => now, leaseMs: 10_000 });
  const queue = new Queue(backend, { now: () => now, createId: () => 'job-persistent-1' });
  await queue.dispatch('reports.daily', { userId: 9 });
  assert.equal(await queue.workOnce({ 'reports.daily': async (payload, job) => { assert.deepEqual(payload, { userId: 9 }); assert.ok(job.leaseToken); assert.equal(await queue.extendLease(job), true); } }), true);
  assert.ok(adapter.calls.some((call) => call.sql.includes('FOR UPDATE SKIP LOCKED')));
  assert.ok(adapter.calls.some((call) => call.sql.includes('CREATE TABLE IF NOT EXISTS') && call.sql.includes('axrnet_jobs')));
});

test('ORM eager-loads belongsTo and hasMany relations in batches and runs hooks', async () => {
  const calls = [];
  const database = {
    dialect: postgresDialect,
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('FROM "users"')) return { rows: [{ id: 1, teamId: 5 }, { id: 2, teamId: 5 }], rowCount: 2 };
      if (sql.includes('FROM "teams"')) return { rows: [{ id: 5, name: 'Platform' }], rowCount: 1 };
      if (sql.includes('FROM "posts"')) return { rows: [{ id: 10, userId: 1 }, { id: 11, userId: 1 }, { id: 12, userId: 2 }], rowCount: 3 };
      if (sql.includes('FROM "user_tags"')) return { rows: [{ userId: 1, tagId: 8 }, { userId: 1, tagId: 9 }, { userId: 2, tagId: 9 }], rowCount: 3 };
      if (sql.includes('FROM "tags"')) return { rows: [{ id: 8, name: 'typescript' }, { id: 9, name: 'web' }], rowCount: 2 };
      return { rows: [], rowCount: 0 };
    },
  };
  const users = new Repository(database, {
    table: 'users', primaryKey: 'id',
    relations: {
      team: { kind: 'belongsTo', model: { table: 'teams', primaryKey: 'id' }, localKey: 'teamId', foreignKey: 'id' },
      posts: { kind: 'hasMany', model: { table: 'posts', primaryKey: 'id' }, localKey: 'id', foreignKey: 'userId' },
      tags: { kind: 'belongsToMany', model: { table: 'tags', primaryKey: 'id' }, localKey: 'id', foreignKey: 'id', pivotTable: 'user_tags', localPivotKey: 'userId', foreignPivotKey: 'tagId' },
    },
    hooks: { beforeCreate(values) { return { ...values, normalized: true }; } },
  });
  const records = await users.findManyWithRelations({}, ['team', 'posts', 'tags']);
  assert.equal(records[0].team.name, 'Platform');
  assert.equal(records[0].posts.length, 2);
  assert.equal(records[1].posts.length, 1);
  assert.deepEqual(records[0].tags.map((tag) => tag.name), ['typescript', 'web']);
  assert.deepEqual(records[1].tags.map((tag) => tag.name), ['web']);
  assert.equal(calls.length, 5, 'relations should be loaded with one or two batched queries each');
});

test('filesystem storage persists data and rejects symlink/path traversal outside its root', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'axrnet-storage-'));
  const outside = await mkdtemp(path.join(tmpdir(), 'axrnet-storage-outside-'));
  const io = {
    resolve: (...parts) => path.resolve(...parts),
    relative: (from, to) => path.relative(from, to),
    dirname: (target) => path.dirname(target),
    realpath,
    lstat,
    separator: path.sep,
    isAbsolute: path.isAbsolute,
    mkdir: (target, options) => mkdir(target, options),
    writeFile: async (target, bytes) => { await writeFile(target, bytes); },
    readFile: async (target) => new Uint8Array(await readFile(target)),
    unlink,
    stat: async (target) => { const value = await stat(target); return { size: value.size, mtime: value.mtime }; },
  };
  try {
    const storage = new FileSystemStorageDriver(io, { root, publicBaseUrl: 'https://cdn.example.test' });
    await storage.put('avatars/user-1.txt', 'hello', { contentType: 'text/plain', metadata: { owner: '7' } });
    const stored = await storage.get('avatars/user-1.txt');
    assert.equal(new TextDecoder().decode(stored.data), 'hello');
    assert.equal(stored.object.metadata.owner, '7');
    await writeFile(path.join(root, 'avatars', 'user-1.txt.axrmeta.json'), 'null');
    const withInvalidSidecar = await storage.get('avatars/user-1.txt');
    assert.equal(new TextDecoder().decode(withInvalidSidecar.data), 'hello', 'invalid optional metadata must not hide the stored bytes');
    assert.equal(withInvalidSidecar.object.contentType, 'application/octet-stream');
    assert.deepEqual(withInvalidSidecar.object.metadata, {});
    await writeFile(path.join(root, 'avatars', 'user-1.txt.axrmeta.json'), JSON.stringify({ contentType: 'text/plain', metadata: { owner: '7', ignored: 42 } }));
    const withPartiallyInvalidSidecar = await storage.get('avatars/user-1.txt');
    assert.equal(withPartiallyInvalidSidecar.object.contentType, 'text/plain');
    assert.deepEqual(withPartiallyInvalidSidecar.object.metadata, { owner: '7' });
    await unlink(path.join(root, 'avatars', 'user-1.txt.axrmeta.json'));
    await symlink(path.join(outside, 'outside-metadata.json'), path.join(root, 'avatars', 'user-1.txt.axrmeta.json'), 'file');
    const withUnsafeOptionalSidecar = await storage.get('avatars/user-1.txt');
    assert.equal(new TextDecoder().decode(withUnsafeOptionalSidecar.data), 'hello', 'unsafe optional metadata must not hide the object bytes');
    assert.deepEqual(withUnsafeOptionalSidecar.object.metadata, {});
    await unlink(path.join(root, 'avatars', 'user-1.txt.axrmeta.json'));
    await assert.rejects(() => storage.put('invalid.txt', 'x', { metadata: { owner: 42 } }), /metadata/);
    await assert.rejects(() => storage.put('invalid.txt', 'x', { contentType: 'text/plain\r\nX-Evil: yes' }), /contentType/);
    assert.equal(await storage.url('avatars/user-1.txt'), 'https://cdn.example.test/avatars/user-1.txt');
    assert.equal(await storage.delete('avatars/user-1.txt'), true);
    await assert.rejects(() => storage.put('../outside.txt', 'no'), /relative path/);
    await storage.put('root-level.txt', 'top-level');
    assert.equal(new TextDecoder().decode((await storage.get('root-level.txt')).data), 'top-level');
    assert.equal(await storage.delete('root-level.txt'), true);
    await symlink(outside, path.join(root, 'escape'), 'junction');
    await assert.rejects(() => storage.put('escape/outside.txt', 'no'), /outside the configured root|symlink traversal|symbolic links/);
    const danglingTarget = path.join(outside, 'created-through-dangling-link.txt');
    await symlink(danglingTarget, path.join(root, 'dangling.txt'), 'file');
    await assert.rejects(() => storage.put('dangling.txt', 'must-not-follow-link'), /symbolic links/);
    await assert.rejects(() => readFile(danglingTarget), { code: 'ENOENT' });
    await symlink(path.join(outside, 'missing-parent'), path.join(root, 'dangling-parent'), 'junction');
    await assert.rejects(() => storage.put('dangling-parent/escape.txt', 'must-not-create-outside'), /symbolic links/);
    await assert.rejects(() => readFile(path.join(outside, 'missing-parent', 'escape.txt')), { code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});

test('S3 storage adapter maps object operations to an injected S3-compatible client', async () => {
  const objects = new Map();
  const client = {
    async putObject(input) { objects.set(input.Key, { body: new Uint8Array(input.Body), contentType: input.ContentType, metadata: input.Metadata, lastModified: new Date() }); },
    async getObject({ Key }) { const value = objects.get(Key); if (!value) { const error = new Error('missing'); error.name = 'NotFound'; throw error; } return { Body: value.body, ContentLength: value.body.byteLength, ContentType: value.contentType, LastModified: value.lastModified, Metadata: value.metadata }; },
    async headObject({ Key }) { const value = objects.get(Key); if (!value) { const error = new Error('missing'); error.name = 'NotFound'; throw error; } return { ContentLength: value.body.byteLength, ContentType: value.contentType, LastModified: value.lastModified, Metadata: value.metadata }; },
    async deleteObject({ Key }) { objects.delete(Key); },
  };
  const storage = new S3StorageDriver(client, 'axrnet-assets', { publicBaseUrl: 'https://cdn.example.test' });
  await storage.put('images/logo.svg', '<svg/>', { contentType: 'image/svg+xml' });
  assert.equal((await storage.get('images/logo.svg')).object.contentType, 'image/svg+xml');
  assert.equal(await storage.exists('images/logo.svg'), true);
  assert.equal(await storage.url('images/logo.svg'), 'https://cdn.example.test/images/logo.svg');
  assert.equal(await storage.delete('images/logo.svg'), true);
});

test('Nodemailer transport maps mail messages to a configured SMTP transporter', async () => {
  let sent;
  const transport = new NodemailerTransport({ async sendMail(message) { sent = message; return { messageId: 'smtp-123' }; } });
  const mailer = new Mailer(transport, { from: { email: 'noreply@example.test', name: 'AXRNET' } });
  const result = await mailer.send({ to: { email: 'user@example.test', name: 'Ada' }, subject: 'Welcome', text: 'Hello' });
  assert.equal(result.messageId, 'smtp-123');
  assert.equal(sent.from, '"AXRNET" <noreply@example.test>');
  assert.equal(sent.to, '"Ada" <user@example.test>');
});

test('Redis scheduler lock uses atomic NX and expiry semantics', async () => {
  const keys = new Set();
  const lock = new RedisSchedulerLock({ async set(key, value, options) { assert.equal(options.NX, true); assert.ok(options.PX > 0); if (keys.has(key)) return null; keys.add(key); return 'OK'; } }, { createToken: () => 'token' });
  assert.equal(await lock.acquire('daily-report:2026-12-11T00:00Z', 60_000), true);
  assert.equal(await lock.acquire('daily-report:2026-12-11T00:00Z', 60_000), false);
});

test('Redis Pub/Sub realtime adapter distributes events through a shared channel', async () => {
  const listeners = new Map();
  const publisher = { async publish(channel, message) { for (const listener of listeners.get(channel) ?? []) listener(message, channel); return listeners.get(channel)?.size ?? 0; } };
  const subscriber = {
    async subscribe(channel, listener) { const set = listeners.get(channel) ?? new Set(); set.add(listener); listeners.set(channel, set); },
    async unsubscribe(channel) { listeners.delete(channel); },
  };
  const realtime = new RedisPubSubRealtimeAdapter(publisher, subscriber, 'test:');
  const received = [];
  const unsubscribe = await realtime.subscribe('users.1', (message) => received.push(message.payload));
  await realtime.publish('users.1', 'user.updated', { id: 1 });
  assert.deepEqual(received, [{ id: 1 }]);
  await unsubscribe();
  await realtime.close();
});

test('Redis rate limiter increments atomically and middleware applies distributed limits', async () => {
  let count = 0;
  const store = new RedisRateLimitStore({ async eval(script, options) {
    assert.equal(options.keys[0], 'test:rate:user-1');
    assert.match(script, /PTTL/);
    assert.match(script, /ttl == -1/);
    assert.match(script, /PEXPIRE/);
    count += 1;
    return [count, 1000];
  } }, { prefix: 'test:rate:' });
  const middleware = distributedRateLimit({ store, max: 1, windowMs: 1000, key: () => 'user-1', now: () => 10_000 });
  const context = { request: new Request('http://localhost/'), method: 'GET', responseHeaders: new Headers(), setHeader(name, value) { this.responseHeaders.set(name, value); } };
  const first = await middleware(context, async () => new Response('ok'));
  const second = await middleware(context, async () => new Response('no'));
  assert.equal(first.status, 200);
  assert.equal(second.status, 429);
  assert.equal(second.headers.get('retry-after'), '1');
});


test('Redis rate limiter rejects invalid counters, TTLs and timestamps', async () => {
  const invalidTtl = new RedisRateLimitStore({ async eval() { return [1, -1]; } });
  await assert.rejects(() => invalidTtl.increment('user:1', 1000, 1000), /invalid count or expiry/);
  let called = false;
  const store = new RedisRateLimitStore({ async eval() { called = true; return [1, 1000]; } });
  await assert.rejects(() => store.increment('', 1000), /non-empty key/);
  await assert.rejects(() => store.increment('user:1', 0), /positive safe-integer/);
  await assert.rejects(() => store.increment('user:1', 1000, Number.NaN), /finite timestamp/);
  assert.equal(called, false);
});
